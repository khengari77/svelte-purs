import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import type { CompileResult, MarkupCallableInfo, PreprocessOptions } from "./types.js";

const require = createRequire(import.meta.url);
const moduleDir = path.dirname(fileURLToPath(import.meta.url));
// dist/compiler.js -> ../purescript-lib
const PURESCRIPT_LIB_DIR = path.resolve(moduleDir, "..", "purescript-lib");

export class PurescriptCompileError extends Error {}

function resolveBinary(pkgName: string, binKey: string): string {
  const pkgJsonPath = require.resolve(`${pkgName}/package.json`);
  const pkgDir = path.dirname(pkgJsonPath);
  const pkg = JSON.parse(fs.readFileSync(pkgJsonPath, "utf8")) as { bin?: string | Record<string, string> };
  const bin = typeof pkg.bin === "string" ? pkg.bin : pkg.bin?.[binKey];
  if (!bin) {
    throw new Error(
      `svelte-purs: could not resolve the "${binKey}" binary from the "${pkgName}" package. Is it installed?`,
    );
  }
  return path.join(pkgDir, bin);
}

/**
 * Runs `<purs> --version` once so the toolchain fails fast (inside our code,
 * with a readable message) instead of letting spago report a bare
 * "Failed to find purs" later. Returns the compiler version.
 */
export function probePurs(pursBin: string): string {
  try {
    const out = execFileSync(pursBin, ["--version"], { encoding: "utf8" });
    return out.trim().split("\n", 1)[0].trim();
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    throw new PurescriptCompileError(
      [
        "svelte-purs: could not run the PureScript compiler bundled with the `purescript` npm package.",
        `resolved compiler: ${pursBin}`,
        "",
        detail,
      ].join("\n"),
    );
  }
}

export function stagePursToolchain(workspaceDir: string, pursBin: string): string {
  const pursBinDir = path.join(workspaceDir, ".bin");
  fs.mkdirSync(pursBinDir, { recursive: true });
  const isWin = process.platform === "win32";
  const pursEntry = path.join(pursBinDir, isWin ? "purs.exe" : "purs");

  let needsStage = !fs.existsSync(pursEntry);
  if (!needsStage) {
    if (isWin) {
      needsStage = fs.statSync(pursEntry).size !== fs.statSync(pursBin).size;
    } else {
      try {
        needsStage = fs.realpathSync(pursEntry) !== pursBin;
      } catch {
        needsStage = true;
      }
    }
  }
  if (needsStage) {
    try {
      fs.rmSync(pursEntry, { force: true });
    } catch {
      // best-effort; the write below overwrites anyway
    }
    if (isWin) {
      fs.copyFileSync(pursBin, pursEntry);
    } else {
      try {
        fs.symlinkSync(pursBin, pursEntry);
      } catch {
        fs.copyFileSync(pursBin, pursEntry);
        fs.chmodSync(pursEntry, 0o755);
      }
    }
  }

  return pursBinDir;
}

/** Turns a raw spago failure into an actionable message where possible. */
function annotateFailure(text: string, workspaceDir: string, dependencies: string[] = []): string {
  if (/Failed to find purs/.test(text)) {
    return [
      text,
      "",
      `svelte-purs stages the bundled \`purs\` compiler into ${workspaceDir}; spago could still not find it.`,
      "Delete the svelte-purs cache directory (default <cwd>/node_modules/.cache/svelte-purs) and rebuild.",
    ].join("\n");
  }
  if (/No spago\.yaml/.test(text)) {
    return [
      text,
      "",
      `svelte-purs expects its compile workspace at ${workspaceDir}; if it looks corrupted, delete the cache directory and rebuild.`,
    ].join("\n");
  }
  if (/ModuleNotFound/.test(text)) {
    const configured = dependencies.length > 0 ? dependencies.join(", ") : "(none)";
    return [
      text,
      "",
      "The compiler could not find a module that PureScript source imports.",
      `Dependencies currently available in the svelte-purs workspace: ${configured}.`,
      "If the module comes from a registry package, add that package to `extraDependencies`",
      "(and pass the same list to both `purescript()` and `purescriptLib()`).",
      "Common package/module split: `Effect` is in the `effect` package, while",
      "`Effect.Console` is in the `console` package.",
      "If you just added a dependency, the workspace lockfile was reset automatically;",
      "rebuild once so spago can resolve the new build plan.",
    ].join("\n");
  }
  if (/\bPrim\.Partial\b/.test(text)) {
    return [
      text,
      "",
      "The `Partial` constraint means a partial function was called without proof that its",
      "argument is valid -- typically `Data.Array.unsafeIndex`, or `head`/`tail` from",
      "`Data.Array.Partial`. Either wrap the call site in `unsafePartial (...)` (from",
      "`Partial.Unsafe`) once you know the index cannot be out of range, or prefer total",
      "alternatives like `Data.Array.index`, which returns a `Maybe`.",
    ].join("\n");
  }
  return text;
}

interface Workspace {
  dir: string;
  bundleCacheDir: string;
  /** Generated `spago.yaml` contents for this request's dependency set. */
  spagoYaml: string;
  dependencies: string[];
}

// -------------------------------------------------------------
// User-authored shared library (`purescriptLibDir`)
// -------------------------------------------------------------

/**
 * The root to walk when a lib dir is a standard spago package (contains
 * `src/`) vs. a bare tree of module files mirroring module paths.
 */
function resolveLibWalkRoot(libDir: string): string {
  const src = path.join(libDir, "src");
  return fs.existsSync(src) && fs.statSync(src).isDirectory() ? src : libDir;
}

function collectPursFiles(root: string): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name.endsWith(".purs")) out.push(full);
    }
  };
  walk(root);
  return out;
}

/**
 * Copies every `.purs` file from the lib dir into the workspace's `src/`,
 * preserving relative paths. spago compiles them alongside each component's
 * own module, so a module like `Data/Cart.purs` becomes `import Data.Cart`
 * inside any `<script lang="purescript">`.
 */
function syncLibSources(workspaceSrcDir: string, libDir?: string): void {
  if (!libDir) return;
  const root = resolveLibWalkRoot(libDir);
  for (const file of collectPursFiles(root)) {
    const rel = path.relative(root, file);
    const target = path.join(workspaceSrcDir, rel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(file, target);
  }
}

/**
 * Content hash of the lib dir, folded into each bundle's cache key. Without
 * this, editing a shared module would return stale bundles for components
 * whose own source never changed (the bundle cache short-circuits before
 * spago runs).
 */
function libHash(libDir?: string): string {
  if (!libDir || !fs.existsSync(libDir)) return "none";
  const root = resolveLibWalkRoot(libDir);
  const hasher = createHash("sha1");
  for (const file of collectPursFiles(root).sort()) {
    hasher.update(path.relative(root, file).split(path.sep).join("/"));
    hasher.update("\0");
    hasher.update(fs.readFileSync(file, "utf8"));
    hasher.update("\0");
  }
  return hasher.digest("hex").slice(0, 16);
}

interface WorkspaceOptions {
  extraDependencies?: string[];
  purescriptLibDir?: string;
}

function ensureWorkspace(cacheRoot: string, opts: WorkspaceOptions = {}): Workspace {
  const dir = path.join(cacheRoot, "workspace");
  const bundleCacheDir = path.join(cacheRoot, "bundles");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(bundleCacheDir, { recursive: true });

  const relLibPath = path.relative(dir, PURESCRIPT_LIB_DIR).split(path.sep).join("/");
  const deps = ["prelude", "svelte-purs-reactive", ...(opts.extraDependencies ?? [])];
  const spagoYaml = [
    "package:",
    "  name: svelte-purs-workspace",
    "  dependencies:",
    ...deps.map((d) => `    - ${d}`),
    "workspace:",
    "  extraPackages:",
    "    svelte-purs-reactive:",
    `      path: ${relLibPath}`,
    "",
  ].join("\n");

  // Deliberately does not write spago.yaml or sync src/: a batch that is
  // already running owns both. The batch writes this request's config right
  // before its spago invocation (see writeWorkspaceConfig).
  return { dir, bundleCacheDir, spagoYaml, dependencies: deps };
}

/**
 * Writes the workspace's `spago.yaml`, dropping the lockfile when the
 * dependency set changes so spago recomputes its build plan instead of reusing
 * a plan that predates the new dependency (issue #7).
 */
function writeWorkspaceConfig(workspaceDir: string, spagoYaml: string): void {
  const spagoYamlPath = path.join(workspaceDir, "spago.yaml");
  const current = fs.existsSync(spagoYamlPath) ? fs.readFileSync(spagoYamlPath, "utf8") : null;
  if (current === spagoYaml) return;
  fs.writeFileSync(spagoYamlPath, spagoYaml);
  fs.rmSync(path.join(workspaceDir, "spago.lock"), { force: true });
}

function formatSpagoError(stdout: string, stderr: string, remap?: SpagoErrorRemap): string {
  try {
    const parsed = JSON.parse(stdout.trim()) as { errors?: Array<Record<string, unknown>> };
    const errors = Array.isArray(parsed.errors) ? parsed.errors : [];
    if (errors.length > 0) {
      const text = errors
        .map((e) => {
          const position = e.position as { startLine?: number; startColumn?: number } | undefined;
          const loc = position ? `${e.filename}:${position.startLine}:${position.startColumn}` : String(e.filename ?? "");
          return `${loc} ${e.errorCode ?? ""}\n${e.message ?? ""}`.trim();
        })
        .join("\n\n");
      return remap ? remapWorkspaceErrors(text, remap) : text;
    }
  } catch {
    // stdout wasn't JSON (e.g. a workspace-config-level failure) -- fall through to stderr.
  }
  const fallback = stderr.trim() || stdout.trim() || "PureScript compilation failed for an unknown reason.";
  return remap ? remapWorkspaceErrors(fallback, remap) : fallback;
}

function runSpagoBuild(
  workspaceDir: string,
  remap?: SpagoErrorRemap,
  dependencies: string[] = [],
): Promise<void> {
  spagoInvocations++;
  const pursBin = resolveBinary("purescript", "purs");
  const spagoBin = resolveBinary("spago", "spago");

  // Fail fast (in our own code, with a readable message) if the bundled
  // compiler cannot run at all, before spago gets a chance to print its bare
  // "Failed to find purs" probe error.
  probePurs(pursBin);

  // The `purescript` npm package ships the compiler as `purs.bin`, but spago
  // looks for a `purs` executable on PATH. Expose it through a private `.bin`
  // directory in the workspace rather than mutating node_modules. spago must
  // run with cwd inside the workspace, where its spago.yaml lives.
  const pursBinDir = stagePursToolchain(workspaceDir, pursBin);

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [spagoBin, "build", "--json-errors"], {
      cwd: workspaceDir,
      env: { ...process.env, PATH: `${pursBinDir}${path.delimiter}${process.env.PATH ?? ""}` },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", (err) =>
      reject(new PurescriptCompileError(`svelte-purs: failed to start spago (${spagoBin}).\n${err.message}`)),
    );
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(
          new PurescriptCompileError(
            annotateFailure(formatSpagoError(stdout, stderr, remap), workspaceDir, dependencies),
          ),
        );
      }
    });
  });
}

// `spago build` mutates a shared `output/`/cache-db in the workspace, so
// concurrent compile requests must not run it in parallel. Requests are also
// *coalesced*: everything queued within one macrotask is written to the
// workspace together and compiled by a SINGLE spago invocation (issue #3),
// then bundled individually. A batch failure falls back to per-request
// builds so only genuinely broken modules fail, each with its own remapped
// error.
let building = false;
let flushScheduled = false;

/** Test hook: how many spago invocations this process has made. */
let spagoInvocations = 0;
export function __spagoInvocationCount(): number {
  return spagoInvocations;
}
/** Test hook: reset {@link __spagoInvocationCount} to zero. */
export function __resetSpagoInvocationCount(): void {
  spagoInvocations = 0;
}

interface PendingJob {
  kind: "component" | "lib";
  moduleName: string;
  /** Absolute bundle output path; also the request identity for dedupe. */
  bundlePath: string;
  /** Entry source handed to esbuild once the module is compiled. */
  entrySource: string;
  /** Directory the esbuild entry lives in (bundleCacheDir or libEsmDir). */
  entryDir: string;
  workspaceDir: string;
  /** `spago.yaml` contents shared by every job in this batch group. */
  spagoYaml: string;
  dependencies: string[];
  libDir?: string;
  component?: CompileRequest;
  /** Set by {@link enqueueJob} when the caller's promise is created. */
  resolve?: (result: CompileResult) => void;
  reject?: (error: unknown) => void;
}

const pendingJobs: PendingJob[] = [];
/** Pending OR currently-running jobs, keyed by their bundle path. */
const jobsByBundle = new Map<string, Promise<CompileResult>>();

function scheduleFlush(): void {
  if (flushScheduled || building) return;
  flushScheduled = true;
  setImmediate(() => {
    flushScheduled = false;
    void runBatch();
  });
}

/**
 * Removes stale/broken module files from the workspace and re-syncs the user
 * library. Runs on EVERY entry point -- including all-cache-hit builds,
 * which otherwise never touch the workspace and would leave a broken module
 * sitting inert until the next miss fails the build (issue #2).
 */
function refreshWorkspaceSources(workspaceDir: string, spagoYaml: string, libDir?: string): void {
  if (building) return; // a running batch owns src/ and spago.yaml
  writeWorkspaceConfig(workspaceDir, spagoYaml);
  const srcDir = path.join(workspaceDir, "src");
  fs.rmSync(srcDir, { recursive: true, force: true });
  fs.mkdirSync(srcDir, { recursive: true });
  syncLibSources(srcDir, libDir);
}

/** Jobs must agree on a workspace, library and dependency plan to batch. */
function groupKey(job: PendingJob): string {
  return [job.workspaceDir, job.libDir ?? "", job.spagoYaml].join("\0");
}

async function runBatch(): Promise<void> {
  if (building) {
    scheduleFlush();
    return;
  }
  if (pendingJobs.length === 0) return;
  building = true;
  try {
    // Jobs may target different workspaces (distinct cache dirs) or different
    // dependency plans; each compatible group gets one spago run.
    const groups = new Map<string, PendingJob[]>();
    while (pendingJobs.length > 0) {
      const job = pendingJobs.shift()!;
      const key = groupKey(job);
      const group = groups.get(key) ?? [];
      group.push(job);
      groups.set(key, group);
    }

    for (const group of groups.values()) {
      try {
        await runJobGroup(group);
      } catch (error) {
        // Nothing should escape runJobGroup, but a stranded job would be a
        // promise that never settles -- reject instead of hanging the caller.
        for (const job of group) job.reject?.(error);
      }
    }
  } finally {
    building = false;
    if (pendingJobs.length > 0) scheduleFlush();
  }
}

async function runJobGroup(jobs: PendingJob[]): Promise<void> {
  const first = jobs[0];
  const srcDir = path.join(first.workspaceDir, "src");
  const libDir = first.libDir;
  const components = jobs.filter((j) => j.kind === "component" && j.component).map((j) => j.component!);

  const attemptBatch = async (): Promise<void> => {
    writeWorkspaceConfig(first.workspaceDir, first.spagoYaml);
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.mkdirSync(srcDir, { recursive: true });
    syncLibSources(srcDir, libDir);
    for (const req of components) {
      fs.writeFileSync(path.join(srcDir, `${req.moduleName}.purs`), req.moduleSource);
    }
    await runSpagoBuild(first.workspaceDir, {
      workspaceDir: first.workspaceDir,
      components: components.map((req) => ({
        moduleName: req.moduleName,
        sourceFile: req.sourceFile!,
        sourceContentStartLine: req.sourceContentStartLine ?? 1,
        bodyLines: req.sourceBodyLines,
      })),
      libDir,
    }, first.dependencies);
  };

  let built = false;
  try {
    await attemptBatch();
    built = true;
  } catch {
    // The combined build failed. Retry each request on its own so innocent
    // components still compile and every author sees only their own error.
    for (const job of jobs) {
      try {
        writeWorkspaceConfig(job.workspaceDir, job.spagoYaml);
        fs.rmSync(srcDir, { recursive: true, force: true });
        fs.mkdirSync(srcDir, { recursive: true });
        syncLibSources(srcDir, libDir);
        if (job.component) {
          fs.writeFileSync(path.join(srcDir, `${job.component.moduleName}.purs`), job.component.moduleSource);
        }
        await runSpagoBuild(job.workspaceDir, {
          workspaceDir: job.workspaceDir,
          components: job.component?.sourceFile
            ? [
                {
                  moduleName: job.component.moduleName,
                  sourceFile: job.component.sourceFile,
                  sourceContentStartLine: job.component.sourceContentStartLine ?? 1,
                  bodyLines: job.component.sourceBodyLines,
                },
              ]
            : [],
          libDir,
        }, job.dependencies);
        job.resolve?.(await finishJob(job));
      } catch (error) {
        job.reject?.(error);
      }
    }
  }
  if (!built) return;

  // The batch compiled, so only per-module bundling is left. Settling the job
  // promises HERE is what keeps a cache-miss compile from hanging forever; the
  // retry path above is not reached on the happy path.
  for (const job of jobs) {
    try {
      job.resolve?.(await finishJob(job));
    } catch (error) {
      job.reject?.(error);
    }
  }
}

/** Bundles a compiled module's output into its cached ESM file. */
async function finishJob(job: PendingJob): Promise<CompileResult> {
  const entryPath = path.join(job.entryDir, `${path.basename(job.bundlePath, ".js")}.entry.mjs`);
  fs.writeFileSync(entryPath, job.entrySource);
  try {
    await esbuild.build({
      entryPoints: [entryPath],
      bundle: true,
      format: "esm",
      platform: "browser",
      outfile: job.bundlePath,
    });
  } finally {
    fs.rmSync(entryPath, { force: true });
  }
  return { bundlePath: job.bundlePath };
}

/**
 * Enqueues a job for the next batch. Identical jobs (same bundle path) share
 * one promise, whether the first is still pending or already compiling.
 */
function enqueueJob(job: PendingJob): Promise<CompileResult> {
  const existing = jobsByBundle.get(job.bundlePath);
  if (existing) return existing;

  let settle!: (result: CompileResult) => void;
  let fail!: (error: unknown) => void;
  const promise = new Promise<CompileResult>((resolve, reject) => {
    settle = resolve;
    fail = reject;
  });
  jobsByBundle.set(job.bundlePath, promise);
  job.resolve = (result) => {
    if (jobsByBundle.get(job.bundlePath) === promise) jobsByBundle.delete(job.bundlePath);
    settle(result);
  };
  job.reject = (error) => {
    if (jobsByBundle.get(job.bundlePath) === promise) jobsByBundle.delete(job.bundlePath);
    fail(error);
  };
  pendingJobs.push(job);
  scheduleFlush();
  return promise;
}

export interface CompileRequest {
  moduleName: string;
  moduleSource: string;
  /** Names to re-export from the bundle: plain bindings plus `svelteReactive_*` helpers. */
  exportNames: string[];
  /** Original component file that produced this module, for error remapping. */
  sourceFile?: string;
  /** 1-based line in `sourceFile` where the `<script lang="purescript">` body begins. */
  sourceContentStartLine?: number;
  /** Number of lines in the verbatim body (the trimmed fragment). Positions
   * past this in the synthesized module are generated helper/re-export code
   * and must not be line-mapped back onto the author's file. */
  sourceBodyLines?: number;
}

/** Fixed number of module lines before the component fragment in the synthesized source. */
const SYNTH_HEADER_LINES = 5;

interface SpagoErrorRemap {
  workspaceDir: string;
  /** Every component module present in this build (batched builds may hold
   * several); errors are matched against all of them. */
  components?: {
    moduleName: string;
    sourceFile: string;
    sourceContentStartLine: number;
    bodyLines?: number;
  }[];
  libDir?: string;
}

/**
 * Rewrites spago error positions that point into the compile workspace back to
 * the author's files: `src/SveltePurs.Component.XH<hash>.purs:7:7` becomes
 * `Probe.svelte:<line>:7`, and `src/Data/Money.purs` becomes the user's lib
 * file. Line mapping is exact for the verbatim body (fragment copied after a
 * fixed header). Positions past the body are generated helper/re-export code:
 * they are labeled as such instead of being mapped onto fabricated source
 * lines.
 */
function remapWorkspaceErrors(text: string, ctx: SpagoErrorRemap): string {
  const srcDir = path.join(ctx.workspaceDir, "src");
  const libRoot = ctx.libDir ? resolveLibWalkRoot(ctx.libDir) : undefined;
  return text
    .split("\n")
    .map((line) => {
      const m = line.match(/^([^:]+):(\d+):(\d+)\s/);
      if (!m) return line;
      const file = m[1];
      const lineNo = Number(m[2]);
      const colNo = Number(m[3]);
      const loc = `${file}:${lineNo}:${colNo}`;
      const abs = path.isAbsolute(file) ? file : path.join(ctx.workspaceDir, file);

      if (ctx.components) {
        const synthRel = (mod: string) => `src/${mod}.purs`;
        const matched = ctx.components.find(
          (c) => file === synthRel(c.moduleName) || abs === path.join(ctx.workspaceDir, synthRel(c.moduleName)),
        );
        if (matched) {
          const { sourceFile, sourceContentStartLine, bodyLines } = matched;
          // Synthesized line SYNTH_HEADER_LINES + 1 is fragment line 1.
          const fragLine = lineNo - SYNTH_HEADER_LINES - 1;
          const inBody = bodyLines === undefined || (fragLine >= 0 && fragLine < bodyLines);
          if (!inBody) {
            // Generated region (helpers/re-exports/header) -- do not fake a
            // source position; the message below names the generated binding.
            return line.replace(loc, `${sourceFile} [generated helper code]`);
          }
          const svelteLine = sourceContentStartLine + fragLine;
          return line.replace(loc, `${sourceFile}:${svelteLine}:${colNo}`);
        }
      }

      // A workspace `src/...` module that also lives in the user's lib dir is
      // that lib file (syncLibSources copies it verbatim), so point the error
      // at the author's copy instead.
      if (libRoot) {
        let rel: string | null = null;
        if (file.startsWith("src/")) rel = file.slice("src/".length);
        else if (abs.startsWith(srcDir + path.sep)) rel = abs.slice(srcDir.length + 1);
        if (rel && rel.endsWith(".purs")) {
          const candidate = path.join(libRoot, rel);
          if (fs.existsSync(candidate)) {
            return line.replace(loc, `${toDisplayPath(candidate)}:${lineNo}:${colNo}`);
          }
        }
      }
      return line;
    })
    .join("\n");
}

function toDisplayPath(p: string): string {
  const cwd = process.cwd();
  const rel = path.relative(cwd, p);
  return rel.startsWith("..") || path.isAbsolute(rel) ? p : rel;
}

/**
 * Compiles a component's PureScript module (as produced by `analyzeScript`)
 * and returns the path to a self-contained ESM bundle exposing exactly
 * `exportNames`. Results are cached on disk by a hash of the module source,
 * so re-preprocessing an unchanged component skips both the compiler and
 * esbuild entirely.
 */
export async function compilePurescriptModule(
  req: CompileRequest,
  options: PreprocessOptions = {},
): Promise<CompileResult> {
  const cacheRoot = path.resolve(options.cacheDir ?? path.join(process.cwd(), "node_modules", ".cache", "svelte-purs"));
  const libDir = options.purescriptLibDir ? path.resolve(options.purescriptLibDir) : undefined;
  const {
    dir: workspaceDir,
    bundleCacheDir,
    spagoYaml,
    dependencies,
  } = ensureWorkspace(cacheRoot, {
    extraDependencies: options.extraDependencies,
    purescriptLibDir: libDir,
  });
  // Purge stale/broken modules and re-sync the lib even when this request is
  // a cache hit, so a warm build never leaves a broken module sitting inert
  // in the workspace (issue #2).
  refreshWorkspaceSources(workspaceDir, spagoYaml, libDir);

  const contentHash = createHash("sha1")
    .update(req.moduleName)
    .update("\0")
    .update(req.moduleSource)
    .update("\0")
    .update(req.exportNames.join(","))
    .update("\0")
    .update(libHash(libDir))
    .digest("hex")
    .slice(0, 16);
  const bundlePath = path.join(bundleCacheDir, `${contentHash}.js`);
  if (fs.existsSync(bundlePath)) {
    return { bundlePath };
  }

  const moduleOutputDir = path.join(workspaceDir, "output", req.moduleName, "index.js");
  const entrySource =
    req.exportNames.length > 0
      ? `export { ${req.exportNames.join(", ")} } from ${JSON.stringify(moduleOutputDir)};\n`
      : "export {};\n";
  return enqueueJob({
    kind: "component",
    moduleName: req.moduleName,
    bundlePath,
    entrySource,
    entryDir: bundleCacheDir,
    workspaceDir,
    spagoYaml,
    libDir,
    dependencies,
    component: req,
  });
}

const MODULE_NAME_RE = /^[A-Z][A-Za-z0-9]*(?:\.[A-Za-z0-9]+)*$/;

/**
 * Returns the `*.purs` file path inside the user lib that declares
 * `module <moduleName>`, or `null` when no such module exists.
 */
function findLibModuleFile(libDir: string, moduleName: string): string | null {
  const root = resolveLibWalkRoot(path.resolve(libDir));
  const rel = moduleName.split(".").join(path.sep) + ".purs";
  const candidate = path.join(root, rel);
  if (fs.existsSync(candidate)) return candidate;
  return null;
}

function availableLibModules(libDir: string): string[] {
  const root = resolveLibWalkRoot(path.resolve(libDir));
  return collectPursFiles(root)
    .map((file) => path.relative(root, file).split(path.sep).join(".").replace(/\.purs$/, ""))
    .sort();
}

/** Counts `->` at top paren depth (paren-wrapped arrows are not function params). */
function countTopLevelArrows(typeText: string): number {
  let depth = 0;
  let count = 0;
  for (let i = 0; i < typeText.length; i++) {
    const c = typeText[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && c === "-" && typeText[i + 1] === ">") {
      count++;
      i++;
    }
  }
  return count;
}

/** True when the type has a top-level `=>` (a type-class dictionary argument). */
function hasTopLevelConstraint(typeText: string): boolean {
  let depth = 0;
  for (let i = 0; i < typeText.length; i++) {
    const c = typeText[i];
    if (c === "(") depth++;
    else if (c === ")") depth--;
    else if (depth === 0 && c === "=" && typeText[i + 1] === ">") return true;
  }
  return false;
}

/** Removes PureScript line/block comments from a type fragment (best effort). */
function stripPursComments(text: string): string {
  return text
    .replace(/\{-[\s\S]*?-\}/g, " ")
    .replace(/--[^\n]*/g, " ");
}

/**
 * Splits a `.purs` file into top-level declaration chunks using the offside
 * rule, then extracts every explicit signature as `name -> type text`.
 */
function collectLibSignatures(source: string): Map<string, string> {
  const signatures = new Map<string, string>();
  let current: string[] = [];
  const flush = () => {
    if (current.length === 0) return;
    const chunk = stripPursComments(current.join("\n")).trimStart();
    const match = chunk.match(/^([a-zA-Z_][a-zA-Z0-9_']*)\s*::([\s\S]*)$/);
    if (match) signatures.set(match[1], match[2].trim());
    current = [];
  };
  for (const line of source.split("\n")) {
    if (/^\S/.test(line) && current.length > 0) flush();
    current.push(line);
  }
  flush();
  return signatures;
}

/**
 * Best-effort metadata for an imported name, from its explicit signature in
 * the user's lib source. `arity` counts visible arguments only; a top-level
 * constraint is reported separately because JavaScript cannot supply the
 * implicit dictionary arguments. Returns null when the module is not in the
 * lib dir or the name has no explicit signature.
 */
export function libModuleInfo(libDir: string, moduleName: string, name: string): MarkupCallableInfo | null {
  const file = findLibModuleFile(libDir, moduleName);
  if (!file) return null;
  const typeText = collectLibSignatures(fs.readFileSync(file, "utf8")).get(name);
  return typeText === undefined ? null : signatureInfo(typeText);
}

function signatureInfo(typeText: string): MarkupCallableInfo {
  return {
    arity: countTopLevelArrows(typeText),
    constrained: hasTopLevelConstraint(typeText),
  };
}

/**
 * Metadata for every explicitly-signatured name in a lib module. Names without
 * a signature are absent; callers must fall back to the uncurrying adapter.
 */
export function libModuleArities(libDir: string, moduleName: string): Record<string, MarkupCallableInfo> {
  const file = findLibModuleFile(libDir, moduleName);
  if (!file) return {};
  const out: Record<string, MarkupCallableInfo> = {};
  for (const [name, typeText] of collectLibSignatures(fs.readFileSync(file, "utf8"))) {
    out[name] = signatureInfo(typeText);
  }
  return out;
}

/**
 * Best-effort arity of an imported name. Kept as a compatibility wrapper;
 * prefer {@link libModuleInfo}, which also reports type-class constraints.
 */
export function libModuleArity(libDir: string, moduleName: string, name: string): number | null {
  return libModuleInfo(libDir, moduleName, name)?.arity ?? null;
}

/**
 * Compiles a module from the user shared library (`purescriptLibDir`) and
 * returns a self-contained ESM bundle exposing that module's top-level names
 * via `export *`. Used to surface PureScript values to plain JavaScript (the
 * `purescriptLib` Vite plugin). Cached under `<cacheDir>/lib-esm/`, keyed by
 * the library content hash so editing a shared module invalidates it.
 */
export async function compileLibModule(
  moduleName: string,
  options: { cacheDir?: string; purescriptLibDir?: string; extraDependencies?: string[] } = {},
): Promise<CompileResult> {
  if (!MODULE_NAME_RE.test(moduleName)) {
    throw new PurescriptCompileError(
      `svelte-purs: "${moduleName}" is not a valid PureScript module name for a library import. ` +
        "Expected a dotted name like Data.Products.",
    );
  }
  if (!options.purescriptLibDir) {
    throw new PurescriptCompileError(
      'svelte-purs: purescriptLibDir is required to compile a library module. Pass it to purescriptLib({ libDir }) ' +
        "and purescript({ purescriptLibDir }) in your vite config.",
    );
  }
  const libDir = path.resolve(options.purescriptLibDir);
  if (!findLibModuleFile(libDir, moduleName)) {
    const available = availableLibModules(libDir);
    const list = available.length > 0 ? `\nAvailable modules:\n  ${available.join("\n  ")}` : "\nThe library directory is empty.";
    throw new PurescriptCompileError(
      `svelte-purs: no module "${moduleName}" in the library.${list}`,
    );
  }

  const cacheRoot = path.resolve(options.cacheDir ?? path.join(process.cwd(), "node_modules", ".cache", "svelte-purs"));
  const { dir: workspaceDir, spagoYaml, dependencies } = ensureWorkspace(cacheRoot, {
    extraDependencies: options.extraDependencies,
    purescriptLibDir: libDir,
  });
  refreshWorkspaceSources(workspaceDir, spagoYaml, libDir);

  const hash = libHash(libDir);
  const libEsmDir = path.join(cacheRoot, "lib-esm");
  fs.mkdirSync(libEsmDir, { recursive: true });
  const bundlePath = path.join(libEsmDir, `${moduleName}-${hash}.js`);
  if (fs.existsSync(bundlePath)) {
    return { bundlePath };
  }

  const moduleOutputDir = path.join(workspaceDir, "output", moduleName, "index.js");
  return enqueueJob({
    kind: "lib",
    moduleName,
    bundlePath,
    entrySource: `export * from ${JSON.stringify(moduleOutputDir)};\n`,
    entryDir: libEsmDir,
    workspaceDir,
    spagoYaml,
    libDir,
    dependencies,
  });
}
