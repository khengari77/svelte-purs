import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
// This example lives in the same repo as the library, so it imports the built
// dist directly. In your own app: `import { purescript, purescriptLib } from "svelte-purs"`.
import { purescript, purescriptLib } from "../../dist/index.js";

const cacheDir = path.resolve(
  fileURLToPath(new URL("../../node_modules/.cache/svelte-purs/lib-import", import.meta.url)),
);

// The library modules use `Data.Array` (`arrays`) and `Data.Maybe` (`maybe`),
// so BOTH the preprocessor and the lib plugin must list them.
const extraDependencies = ["arrays", "maybe"];

export default defineConfig({
  plugins: [
    svelte({
      preprocess: [
        purescript({
          cacheDir,
          purescriptLibDir: "./src/lib",
          extraDependencies,
        }),
      ],
    }),
    purescriptLib({
      libDir: "./src/lib",
      cacheDir,
      extraDependencies,
    }),
  ],
  // Same reason as the other examples: skip Vite's dependency scan so the
  // unknown `<script lang="purescript">` never trips prebundling.
  optimizeDeps: {
    entries: [],
  },
});
