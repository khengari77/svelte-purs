import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
// This example lives in the same repo as the preprocessor, so it imports the
// built library directly. For your own app: `import { purescript } from "svelte-purs"`.
import { purescript } from "../../dist/index.js";

const cacheDir = path.resolve(
  fileURLToPath(new URL("../../node_modules/.cache/svelte-purs/blog", import.meta.url)),
);

export default defineConfig({
  plugins: [
    svelte({
      preprocess: [
        purescript({
          cacheDir,
          // The blog's search logic needs `Data.String.CodeUnits`/`Pattern`
          // (`strings`) and `Data.Array` (`arrays`), neither re-exported by
          // `prelude` in the installed version.
          extraDependencies: ["arrays", "strings"],
        }),
      ],
    }),
  ],
  // The PureScript `lang` is unknown to esbuild, so Vite's dependency *scan*
  // (which applies plugin transforms but not the final transform output) trips
  // over `<script lang="purescript">` before optimization. Skipping the initial
  // scan disables prebundling; the dev server still transforms and serves every
  // module on demand. See https://vitejs.dev/config/dep-optimization-options.
  optimizeDeps: {
    entries: [],
  },
});