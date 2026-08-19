# svelte-purs

A Svelte preprocessor that lets you write your component logic in **PureScript**.
`<script lang="purescript">` blocks are type-checked by the real `purs`
compiler, bundled to ESM, and wired into Svelte's `<script>` and `$:`
reactive statements — so the logic is real PureScript and the reactivity is
real Svelte.

```svelte
<script lang="purescript">
add :: Int -> Int -> Int
add x y = x + y

count :: ReactiveVar Int
count = reactive (pure 0)

doubled :: ReactiveVar Int
doubled = reactive do
  c <- read count
  pure (c * 2)
</script>

<p>{count} × 2 = {doubled}</p>
<button on:click={() => count = count + 1}>+1</button>
<p>{add(2, 3)}</p>
```

## Quick start

```sh
npm create svelte-purs@latest my-app
cd my-app
npm install
npm run dev
```

That scaffolds a ready-to-run Vite + Svelte project with the `purescript()`
preprocessor wired into `vite.config.js` and a small example component in
`src/App.svelte`. Until `svelte-purs` is on npm, point the scaffold at the
repo instead of the registry:

```sh
npm create svelte-purs@latest my-app --source github:khengari77/svelte-purs
```

## How it works

1. The preprocessor parses the `<script lang="purescript">` source with a
   tree-sitter grammar, falling back to a heuristic parser if the native
   binding is unavailable on the platform.
2. Each `reactive ...` declaration is rewritten into a plain top-level
   PureScript function of its `read` dependencies. The module is compiled with
   `purs`/`spago`, so any type error fails the build with a readable message.
3. The compiled module is bundled with esbuild into a self-contained ESM file
   and cached on disk (hashed by module source), so unchanged components skip
   compilation entirely.
4. `generateScript` emits the final script: a namespace import of the bundle,
   `const` bindings for plain values and functions, a `let` for every
   zero-dependency reactive variable, and a `$:` statement for every derived
   one.

## The reactive DSL

Types for the DSL live in `purescript-lib/src/Svelte/Reactive.purs` and have
real, type-checking `Monad` semantics (isomorphic to `Identity`). The
preprocessor never runs this code — it pattern-matches the *source* — but
because the semantics are real, a `reactive` block that doesn't type-check is
caught by `purs` as a normal compiler error.

### Reactive variables

- `count :: ReactiveVar Int` — declare every reactive variable with its
  `ReactiveVar T` type. The typed signature keeps the generated helper
  monomorphic (without it, `purs` may eta-generalize the helper into a
  typeclass-dict-taking function).
- `x = reactive (pure 0)` — a *plain* reactive variable: its value can be
  reassigned from markup, like a Svelte `let`. Reads from markup: `{count}`;
  reassigns: `on:click={() => count = count + 1}`; `bind:value` works too.
- `x = reactive do ... pure <expr>` — a *derived* variable: recomputes
  whenever one of its `read` sources changes, like a Svelte `$:` statement.
  You can read as many variables as you like:

```purescript
total :: ReactiveVar Int
total = reactive do
  d <- read doubled
  o <- read offset
  pure (d + o)
```

Derived variables transparently chain: `total` depends on `doubled`, which
depends on `count`, and updating `count` recomputes both.

### Plain bindings

Top-level functions (e.g. `add x y = x + y`) and values are exported into the
component's script as well. Multi-argument PureScript functions compile
curried, so the preprocessor wraps them in an uncurrying adapter to allow flat
calls from markup — `add(count, 1)`, not `add(count)(1)`.

## Installation

```sh
npm install --save-dev svelte-purs
```

`svelte-purs` ships the `purescript` and `spago` npm binaries as dependencies,
so no global PureScript toolchain is required. Bundles are cached under
`<cwd>/node_modules/.cache/svelte-purs` (override with `cacheDir`).

> New project? `npm create svelte-purs@latest` does all of this for you.

### Usage with Vite

```js
// vite.config.js
import { svelte } from "@sveltejs/vite-plugin-svelte";
import { purescript } from "svelte-purs";

export default defineConfig({
  plugins: [
    svelte({
      preprocess: [purescript()],
    }),
  ],
  // The PureScript `lang` is unknown to esbuild, so Vite's dependency scan
  // trips over it; skip prebundling and let the dev server transform on demand.
  optimizeDeps: {
    entries: [],
  },
});
```

### Usage with SvelteKit and others

Any Svelte preprocessor configuration accepts the same group — add
`purescript()` to your `preprocess` array.

## Sharing PureScript across components (`purescriptLibDir`)

Each component's `<script lang="purescript">` is compiled as its own isolated
module, so to reuse money/catalog/filtering logic across many components you
put it in a **shared library directory** instead of duplicating it. Point the
option at a folder of `.purs` modules and every component can `import` them
directly.

```js
// vite.config.js
svelte({
  preprocess: [
    purescript({
      purescriptLibDir: "./src/lib", // any component may `import Data.Cart` etc.
    }),
  ],
})
```

The library supports both a standard package layout (`./src/lib/src/**`) and a
bare tree of module files (`./src/lib/Data/Cart.purs` → `module Data.Cart`).
Modules in the library are type-checked together with every component on
`npm run build`, and editing them invalidates the cached bundle of any
component that (transitively) imports them. If a library module imports
registry packages (e.g. `Data.Array`), list them in `extraDependencies` just
like the component modules do.

### Importing the same library from plain JS (`purescriptLib`)

So far the shared library is only reachable from `<script lang="purescript">`.
To call it from a **plain JS/TS script or module**, add the `purescriptLib`
Vite plugin:

```js
// vite.config.js
import { purescript, purescriptLib } from "svelte-purs/vite";

export default {
  plugins: [
    svelte({
      preprocess: [
        purescript({
          purescriptLibDir: "./src/lib",
          extraDependencies: ["arrays", "maybe"],
        }),
      ],
    }),
    purescriptLib({
      libDir: "./src/lib",
      extraDependencies: ["arrays", "maybe"],
    }),
    // ...
  ],
};
```

The plugin must be told about the same directory (`libDir` = the shared
library, `cacheDir` and `extraDependencies` must match the preprocessor), and
it compiles each PureScript module as a bundle that you resolve with a
`svelte-purs:` import:

```js
// money.js
import { products, findProduct, formatPrice } from "svelte-purs:Data.Products";

findProduct("b")(products); // { sku: 'b', name: 'Linen Shirt', price: 45 }
```

Two things to know:

- PureScript functions are **curried**, so a two-argument function from
  PureScript is called as `fn(arg1)(arg2)` from JS.
- Bunched bundles are cached under the Vite cache dir and invalidated whenever
  any library module changes. Editing library `.purs` files triggers a full
  page reload (the plugin cannot cheaply map a changed library module to the
  modules that depend on it). The type of a value is the PureScript type —
  records stay plain objects, `Maybe` values arrive as `Just`/`Nothing`
  instances.

## Props and store bridges: a companion `<script>`

Svelte 4 allows only one instance-level `<script>` per component. When you
need `export let` props or a `$:` bridge to a Svelte store next to your
PureScript, add a plain `<script>` alongside `<script lang="purescript">`;
the preprocessor merges them into a single script before Svelte parses the
component.

```svelte
<script lang="purescript">
  lineTotal :: Int -> Int -> Int
  lineTotal price qty = price * qty
</script>

<script>
  export let price = 0;
  export let qty = 1;
  $: subtotal = lineTotal(price, qty); // calls the PureScript function
</script>

<p>{subtotal}</p>
```

`<script context="module">` blocks are left untouched; more than one companion
instance script is an error.

## Development

```sh
npm install
npm run build     # compile TypeScript
npm test          # full test suite (vitest)
npm run test:unit # parser + rewrite tests only
```

The examples live next to this repo and use the built `dist`:

```sh
npm run build
npm --workspace svelte-purs-demo run dev   # counter with derived-variable chains
npm --workspace svelte-purs-blog run dev   # blog with live search + tag filtering
npm --workspace svelte-purs-lib-import run dev   # shared lib used from PureScript and JS
```

The blog also shows how to pull additional PureScript registry packages into
the build via the `extraDependencies` preprocessor option (`arrays`,
`strings`).

The `svelte-purs-lib-import` example wires up a shared library directory that
is consumed **both** from a component's `<script lang="purescript">` and from
plain JS via the `purescriptLib` Vite plugin:

## Limitations

- Every reactive variable should carry a `ReactiveVar T` type signature so the
  generated helper stays monomorphic.
- Reactive variables map to Svelte `let`/`$:` boundaries; arbitrary Svelte
  reactivity beyond that (e.g. deep stores) is not modeled.
- Requires a file on disk: components using `<script lang="purescript">` must
  be processed with a `filename`.

## License

MIT