import { defineConfig } from "vite";
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { purescript } from "svelte-purs";

export default defineConfig({
  plugins: [
    svelte({
      preprocess: [purescript()],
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
