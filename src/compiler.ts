import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import * as esbuild from "esbuild";
import type { CompileResult, PreprocessOptions } from "./types.js";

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
function annotateFailure(text: string, workspaceDir: string): string {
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

  const spagoYamlPath = path.join(dir, "spago.yaml");
  if (!fs.existsSync(spagoYamlPath) || fs.readFileSync(spagoYamlPath, "utf8") !== spagoYaml) {
    fs.writeFileSync(spagoYamlPath, spagoYaml);
  }

  syncLibSources(path.join(dir, "src"), opts.purescriptLibDir);

  return { dir, bundleCacheDir };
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

function runSpagoBuild(workspaceDir: string, remap?: SpagoErrorRemap): Promise<void> {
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
        reject(new PurescriptCompileError(annotateFailure(formatSpagoError(stdout, stderr, remap), workspaceDir)));
      }
    });
  });
}

// `spago build` mutates a shared `output/`/cache-db in the workspace, so
// concurrent preprocess calls (e.g. Vite processing several components at
// once) must not run it in parallel. Serialize through a simple queue.
let buildQueue: Promise<void> = Promise.resolve();
function serialized<T>(fn: () => Promise<T>): Promise<T> {
  const result = buildQueue.then(fn, fn);
  buildQueue = result.then(
    () => undefined,
    () => undefined,
  );
  return result;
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
  component?: {
    moduleName: string;
    sourceFile: string;
    sourceContentStartLine: number;
    bodyLines?: number;
  };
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

      if (ctx.component) {
        const synthRel = `src/${ctx.component.moduleName}.purs`;
        if (file === synthRel || abs === path.join(ctx.workspaceDir, synthRel)) {
          const { sourceFile, sourceContentStartLine, bodyLines } = ctx.component;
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
  const { dir: workspaceDir, bundleCacheDir } = ensureWorkspace(cacheRoot, {
    extraDependencies: options.extraDependencies,
    purescriptLibDir: libDir,
  });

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

  const remap: SpagoErrorRemap = {
    workspaceDir,
    component:
      req.sourceFile && req.sourceContentStartLine != null
        ? {
            moduleName: req.moduleName,
            sourceFile: req.sourceFile,
            sourceContentStartLine: req.sourceContentStartLine,
            bodyLines: req.sourceBodyLines,
          }
        : undefined,
    libDir,
  };

  return serialized(async () => {
    // Another queued call may have produced this exact bundle already.
    if (fs.existsSync(bundlePath)) {
      return { bundlePath };
    }
    prepareSources(path.join(workspaceDir, "src"), libDir, req);

    await runSpagoBuild(workspaceDir, remap);

    const moduleOutputDir = path.join(workspaceDir, "output", req.moduleName, "index.js");
    const entryPath = path.join(bundleCacheDir, `${contentHash}.entry.mjs`);
    const entrySource =
      req.exportNames.length > 0
        ? `export { ${req.exportNames.join(", ")} } from ${JSON.stringify(moduleOutputDir)};\n`
        : "export {};\n";
    fs.writeFileSync(entryPath, entrySource);

    try {
      await esbuild.build({
        entryPoints: [entryPath],
        bundle: true,
        format: "esm",
        platform: "browser",
        outfile: bundlePath,
      });
    } finally {
      fs.rmSync(entryPath, { force: true });
    }

    return { bundlePath };
  });
}

/**
 * Prepares `src/` for a single spago build: clears every previous module file
 * (components compile one-at-a-time and stale, now-broken modules would fail
 * later builds), re-syncs the user shared library, then writes the (optional)
 * component module that is the subject of this build.
 */
function prepareSources(srcDir: string, libDir: string | undefined, component?: CompileRequest): void {
  fs.rmSync(srcDir, { recursive: true, force: true });
  fs.mkdirSync(srcDir, { recursive: true });
  syncLibSources(srcDir, libDir);
  if (component) {
    fs.writeFileSync(path.join(srcDir, `${component.moduleName}.purs`), component.moduleSource);
  }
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

/**
 * Best-effort arity of an imported name, from its explicit signature's
 * top-level arrows in the user's lib source. Returns null when the module is
 * not in the lib dir or the name has no explicit signature; codegen then
 * falls back to the uncurrying adapter (i.e. assumes a function).
 */
export function libModuleArity(libDir: string, moduleName: string, name: string): number | null {
  const file = findLibModuleFile(libDir, moduleName);
  if (!file) return null;
  const lines = fs.readFileSync(file, "utf8").split("\n");
  const re = new RegExp(`^\\s*${name}\\s*::(.*)$`);
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(re);
    if (!m) continue;
    const acc = [m[1]];
    for (let j = i + 1; j < lines.length; j++) {
      if (/^\s/.test(lines[j])) acc.push(lines[j]);
      else break;
    }
    return countTopLevelArrows(acc.join(" "));
  }
  return null;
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
  const { dir: workspaceDir } = ensureWorkspace(cacheRoot, {
    extraDependencies: options.extraDependencies,
    purescriptLibDir: libDir,
  });

  const hash = libHash(libDir);
  const libEsmDir = path.join(cacheRoot, "lib-esm");
  fs.mkdirSync(libEsmDir, { recursive: true });
  const bundlePath = path.join(libEsmDir, `${moduleName}-${hash}.js`);
  if (fs.existsSync(bundlePath)) {
    return { bundlePath };
  }

  return serialized(async () => {
    if (fs.existsSync(bundlePath)) {
      return { bundlePath };
    }
    prepareSources(path.join(workspaceDir, "src"), libDir);

    await runSpagoBuild(workspaceDir, { workspaceDir, libDir });

    const moduleOutputDir = path.join(workspaceDir, "output", moduleName, "index.js");
    if (!fs.existsSync(moduleOutputDir)) {
      throw new PurescriptCompileError(
        `svelte-purs: spago built successfully but produced no "output/${moduleName}/index.js". ` +
          `Does "${moduleName}" declare the right module name?`,
      );
    }
    const entryPath = path.join(libEsmDir, `${moduleName}-${hash}.entry.mjs`);
    fs.writeFileSync(entryPath, `export * from ${JSON.stringify(moduleOutputDir)};\n`);

    try {
      await esbuild.build({
        entryPoints: [entryPath],
        bundle: true,
        format: "esm",
        platform: "browser",
        outfile: bundlePath,
      });
    } finally {
      fs.rmSync(entryPath, { force: true });
    }

    return { bundlePath };
  });
}
