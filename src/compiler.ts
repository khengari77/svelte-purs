import { spawn } from "node:child_process";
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

interface Workspace {
  dir: string;
  bundleCacheDir: string;
}

function ensureWorkspace(cacheRoot: string, extraDependencies: string[]): Workspace {
  const dir = path.join(cacheRoot, "workspace");
  const bundleCacheDir = path.join(cacheRoot, "bundles");
  fs.mkdirSync(path.join(dir, "src"), { recursive: true });
  fs.mkdirSync(bundleCacheDir, { recursive: true });

  const relLibPath = path.relative(dir, PURESCRIPT_LIB_DIR).split(path.sep).join("/");
  const deps = ["prelude", "svelte-purs-reactive", ...extraDependencies];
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

  // The `purescript` npm package ships the compiler as `purs.bin`, but spago
  // looks for a `purs` executable on PATH. Expose it through a private `.bin`
  // directory in the workspace rather than mutating node_modules.
  const pursBinDir = path.join(workspaceDir, ".bin");
  fs.mkdirSync(pursBinDir, { recursive: true });
  const pursLink = path.join(pursBinDir, "purs");
  if (!fs.existsSync(pursLink)) {
    fs.symlinkSync(pursBin, pursLink);
  }

  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [spagoBin, "build", "--json-errors"], {
      cwd: workspaceDir,
      env: { ...process.env, PATH: `${pursBinDir}${path.delimiter}${process.env.PATH ?? ""}` },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d: Buffer) => (stdout += d.toString()));
    child.stderr.on("data", (d: Buffer) => (stderr += d.toString()));
    child.on("error", reject);
    child.on("close", (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new PurescriptCompileError(formatSpagoError(stdout, stderr)));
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
  const { dir: workspaceDir, bundleCacheDir } = ensureWorkspace(cacheRoot, options.extraDependencies ?? []);

  const contentHash = createHash("sha1")
    .update(req.moduleName)
    .update("\0")
    .update(req.moduleSource)
    .update("\0")
    .update(req.exportNames.join(","))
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

    const modulePath = path.join(workspaceDir, "src", `${req.moduleName}.purs`);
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
