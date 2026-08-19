import fs from "node:fs";
import path from "node:path";
import { compileLibModule } from "./compiler.js";

export interface PurescriptLibOptions {
  /** Directory of user `.purs` modules to expose to plain JS. Must mirror the
   * preprocessor's `purescriptLibDir` option. */
  libDir: string;
  /** Must mirror the preprocessor `purescript()` option so both share one compile workspace. */
  cacheDir?: string;
  /** Must mirror the preprocessor `extraDependencies` option so both build against one spago.yaml. */
  extraDependencies?: string[];
}

const ID_PREFIX = "svelte-purs:";
const VIRTUAL_PREFIX = "\0" + ID_PREFIX;

// Vite chooses plugins structurally; avoid importing its ("vite" is not a
// runtime dependency here, and the plugin must work in any Vite app).
interface VitePluginLike {
  name: string;
  resolveId?: (source: string) => string | null;
  load?: (id: string) => Promise<{ code: string; map: null } | null>;
  handleHotUpdate?: (ctx: {
    file: string;
    server: { ws: { send: (payload: { type: string }) => void } };
  }) => void;
}

/**
 * A Vite plugin that makes every module in a PureScript library directory
 * importable from plain JavaScript as `svelte-purs:<ModuleName>` (e.g.
 * `svelte-purs:Data.Products`). Each module is compiled through the same
 * spago workspace + esbuild pipeline as component scripts and served as a
 * self-contained ESM virtual module, cached by the library's content hash and
 * built lazily on first import.
 *
 * @example
 * ```js
 * import { purescript } from "svelte-purs";
 * import { purescriptLib } from "svelte-purs";
 *
 * export default defineConfig({
 *   plugins: [
 *     svelte({ preprocess: [purescript({ purescriptLibDir: "./src/lib" })] }),
 *     purescriptLib({ libDir: "./src/lib" }),
 *   ],
 * });
 * ```
 */
export function purescriptLib(options: PurescriptLibOptions): VitePluginLike {
  return {
    name: "svelte-purs:lib",

    resolveId(source) {
      return source.startsWith(ID_PREFIX) ? VIRTUAL_PREFIX + source.slice(ID_PREFIX.length) : null;
    },

    async load(id) {
      if (!id.startsWith(VIRTUAL_PREFIX)) return null;
      const moduleName = id.slice(VIRTUAL_PREFIX.length);
      const { bundlePath } = await compileLibModule(moduleName, {
        cacheDir: options.cacheDir,
        purescriptLibDir: options.libDir,
        extraDependencies: options.extraDependencies,
      });
      return { code: fs.readFileSync(bundlePath, "utf8"), map: null };
    },

    handleHotUpdate(ctx) {
      const libDir = path.resolve(options.libDir);
      const file = path.resolve(ctx.file);
      const within = file === libDir || file.startsWith(libDir + path.sep);
      if (within && file.endsWith(".purs")) {
        // A library module changed: every import of `svelte-purs:*` and every
        // component that imports the library must recompile, so a full reload
        // is the honest, simple behaviour (spago/esbuild caches make the
        // rebuild cheap).
        ctx.server.ws.send({ type: "full-reload" });
      }
    },
  };
}