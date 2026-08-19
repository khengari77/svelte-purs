<script lang="purescript">
-- The same library module is shared two ways:
--   1. here, inside <script lang="purescript"> (compiled by the preprocessor)
--   2. from plain JS, via `import ... from "svelte-purs:Data.Products"` (see
--      src/products.js) — one source of truth, no hand-maintained mirrors.
--
-- Only *locally defined* top-level bindings are exported to the component's
-- script/markup scope, so imported names are aliased into local bindings
-- (`allProducts`, `priceText`) where the markup needs them.
import Data.Products (Product, findProduct, formatPrice, lineTotal, products)

allProducts :: Array Product
allProducts = products

priceText :: Product -> String
priceText p = formatPrice p.price

totalText :: Int -> String
totalText = formatPrice

selectedSku :: ReactiveVar String
selectedSku = reactive (pure "a")

qty :: ReactiveVar Int
qty = reactive (pure 2)

selected = reactive do
  sku <- read selectedSku
  pure (findProduct sku allProducts)

lineTotalVar = reactive do
  p <- read selected
  q <- read qty
  pure (lineTotal p.price q)
</script>

<main>
  <h1>catalog</h1>
  <p class="lede">
    <strong>{selected.name}</strong> &middot; {priceText(selected)} each
  </p>

  <label>
    Product
    <select bind:value={selectedSku}>
      {#each allProducts as p}
        <option value={p.sku}>{p.name}</option>
      {/each}
    </select>
  </label>

  <label>
    Qty
    <input type="number" min="0" bind:value={qty} />
  </label>

  <p id="total">Total: {totalText(lineTotalVar)}</p>
</main>

<style>
  :global(:root) {
    color-scheme: dark;
  }
  :global(body) {
    margin: 0;
    display: grid;
    place-items: center;
    min-height: 100vh;
    background: #10131a;
    color: #e8e8f0;
    font-family: system-ui, -apple-system, sans-serif;
  }
  main {
    display: grid;
    gap: 1rem;
    width: 24rem;
  }
  h1 {
    margin: 0;
    font-size: 1.5rem;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: #7aa2ff;
  }
  .lede {
    margin: 0;
    font-size: 1.15rem;
  }
  label {
    display: flex;
    justify-content: space-between;
    align-items: center;
    color: #9aa0b4;
  }
  select,
  input {
    background: #1b1f29;
    border: 1px solid #30364a;
    color: #e8e8f0;
    border-radius: 8px;
    padding: 0.4rem 0.6rem;
  }
  #total {
    font-size: 1.3rem;
    margin: 0;
  }
</style>
