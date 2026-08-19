<script lang="purescript">
-- This <script> is real PureScript, type-checked by `purs` at build time.
--
--   x = reactive (pure <expr>)   -> a mutable reactive variable
--   x = reactive do ...          -> a derived variable, re-computed whenever
--                                    any var it `read`s changes
--
-- Rules of thumb:
--   * declare every reactive var's type:  count :: ReactiveVar Int
--   * derived vars with heterogeneous reads omit the signature
--   * `pure <expr>` tails must stay on one line

add :: Int -> Int -> Int
add x y = x + y

count :: ReactiveVar Int
count = reactive (pure 0)

doubled :: ReactiveVar Int
doubled = reactive do
  c <- read count
  pure (c * 2)
</script>

<main>
  <h1>svelte + purescript</h1>
  <p class="value">
    {count} &times; 2 = <strong>{doubled}</strong>
  </p>
  <div class="row">
    <button on:click={() => (count = count - 1)}>&minus;1</button>
    <button on:click={() => (count = count + 1)}>+1</button>
  </div>
  <p>add(2, 3) = {add(2, 3)}</p>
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
    background: #0f1115;
    color: #e6edf3;
    font-family: system-ui, -apple-system, sans-serif;
  }

  main {
    text-align: center;
  }

  h1 {
    font-size: 1.4rem;
    letter-spacing: 0.05em;
    text-transform: uppercase;
    color: #58a6ff;
  }

  .value {
    font-size: 1.6rem;
    margin: 1.5rem 0;
  }

  .row {
    display: flex;
    gap: 0.5rem;
    justify-content: center;
  }

  button {
    padding: 0.5rem 1.25rem;
    font-size: 1.1rem;
    border-radius: 8px;
    border: 1px solid #30363d;
    background: #21262d;
    color: #e6edf3;
    cursor: pointer;
  }

  button:hover {
    border-color: #58a6ff;
  }
</style>
