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

function formatSpagoError(stdout: string, stderr: string): string {
  try {
    const parsed = JSON.parse(stdout.trim()) as { errors?: Array<Record<string, unknown>> };
    const errors = Array.isArray(parsed.errors) ? parsed.errors : [];
    if (errors.length > 0) {
      return errors
        .map((e) => {
          const position = e.position as { startLine?: number; startColumn?: number } | undefined;
          const loc = position ? `${e.filename}:${position.startLine}:${position.startColumn}` : String(e.filename ?? "");
          return `${loc} ${e.errorCode ?? ""}\n${e.message ?? ""}`.trim();
        })
        .join("\n\n");
    }
  } catch {
    // stdout wasn't JSON (e.g. a workspace-config-level failure) -- fall through to stderr.
  }
  return stderr.trim() || stdout.trim() || "PureScript compilation failed for an unknown reason.";
}

function runSpagoBuild(workspaceDir: string): Promise<void> {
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
        reject(new PurescriptCompileError(annotateFailure(formatSpagoError(stdout, stderr), workspaceDir)));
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

  return serialized(async () => {
    // Another queued call may have produced this exact bundle already.
    if (fs.existsSync(bundlePath)) {
      return { bundlePath };
    }

    // Each component bundles independently, so stale component modules left
    // behind by earlier compiles (edited or deleted components) must not sit
    // in the workspace: spago compiles everything under src/ and a stale,
    // now-broken module would fail every build that touches it. Clear the
    // source tree and re-sync the user shared library (purescriptLibDir)
    // plus the current component module.
    const srcDir = path.join(workspaceDir, "src");
    fs.rmSync(srcDir, { recursive: true, force: true });
    fs.mkdirSync(srcDir, { recursive: true });
    syncLibSources(srcDir, libDir);

    const modulePath = path.join(srcDir, `${req.moduleName}.purs`);
    fs.writeFileSync(modulePath, req.moduleSource);

    await runSpagoBuild(workspaceDir);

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
