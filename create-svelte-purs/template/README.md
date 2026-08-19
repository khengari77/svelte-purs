# {{name}}

A Svelte + PureScript app using [svelte-purs](https://github.com/khengari77/svelte-purs).

## Develop

```sh
npm install
npm run dev       # start the dev server
npm run build     # production build (also type-checks the PureScript)
npm run preview   # preview the production build
```

`npm run build` runs `purs` against every `<script lang="purescript">` block.
A broken type produces a readable `TypesDoNotUnify` (or similar) error that
points at the `.svelte` file.

## What's here

- `src/App.svelte` — a `<script lang="purescript">` block with two reactive
  vars (`count`, `doubled`) and a plain function (`add`). The DSL is described
  in the comments at the top of the block.
- `vite.config.js` — wires the `purescript()` preprocessor into Svelte and
  disables Vite's dependency scan (`optimizeDeps.entries = []`); see the
  comment in the file.

## Editor support (optional)

- PureScript highlighting inside `.svelte` files requires the `purescript`
  tree-sitter parser plus an `injections.scm` for Svelte. In Neovim
  (nvim-treesitter) that looks like this in `after/queries/svelte/injections.scm`:

  ```scm
  ; extends
  ((script_element
     (start_tag
       (attribute (attribute_name) @_attr (#eq? @_attr "lang")
         (quoted_attribute_value (attribute_value) @_lang)))
     (raw_text) @purescript
     (#eq? @_lang "purescript"))
    (#not-eq? @_lang "ts"))
  ```

  Standalone `.purs` files highlight out of the box once the `purescript`
  parser is installed.
