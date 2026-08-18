<script lang="purescript">
-- All the logic below is real PureScript, type-checked by `purs` and
-- exported into the markup through the svelte-purs preprocessor.
--
-- `reactive (pure <expr>)` declares a plain reactive variable; its value
-- can be reassigned from markup (it becomes a `let`).
-- `reactive do`
--   a <- read x
--   b <- read y
--   pure <expr>
-- declares a derived variable that re-computes from its `read` sources
-- (it becomes a `$:` statement). Declare every reactive var with its
-- `ReactiveVar T` type so the generated helper stays monomorphic.

add :: Int -> Int -> Int
add x y = x + y

inc :: Int -> Int -> Int
inc n s = n + s

dec :: Int -> Int -> Int
dec n s = n - s

describe :: Int -> String
describe n = "the count is " <> show n

count :: ReactiveVar Int
count = reactive (pure 0)

step :: ReactiveVar Int
step = reactive (pure 2)

offset :: ReactiveVar Int
offset = reactive (pure 10)

doubled :: ReactiveVar Int
doubled = reactive do
  c <- read count
  pure (c * 2)

total :: ReactiveVar Int
total = reactive do
  d <- read doubled
  o <- read offset
  pure (d + o)

first :: ReactiveVar String
first = reactive (pure "Ada")

last :: ReactiveVar String
last = reactive (pure "Lovelace")

fullName :: ReactiveVar String
fullName = reactive do
  f <- read first
  l <- read last
  pure (f <> " " <> l)
</script>

<div class="demo">
  <h1>svelte-purs</h1>
  <p class="lede">A counter whose logic is written in <strong>PureScript</strong>.</p>

  <section>
    <div class="row">
      <h2>Counter</h2>
      <div class="value">{count}</div>
    </div>
    <div class="row">
      <button on:click={() => count = dec(count, step)}>-{step}</button>
      <button on:click={() => count = inc(count, step)}>+{step}</button>
      <label>
        step
        <select
          value={step}
          on:change={(e) => (step = Number(e.currentTarget.value))}
        >
          <option value={1}>1</option>
          <option value={2}>2</option>
          <option value={5}>5</option>
          <option value={10}>10</option>
        </select>
      </label>
    </div>
    <p id="describe">{describe(count)}</p>
    <p id="doubled">doubled (count &times; 2) = <strong>{doubled}</strong></p>
    <p id="total">total (doubled + offset={offset}) = <strong>{total}</strong></p>
  </section>

  <section>
    <div class="row">
      <h2>String chain</h2>
      <p id="greeting">Hello, <strong>{fullName}</strong>!</p>
    </div>
    <div class="row">
      <label>
        first
        <input bind:value={first} />
      </label>
      <label>
        last
        <input bind:value={last} />
      </label>
    </div>
  </section>

  <p class="foot">
    PureScript: <code>{add(2, 3)}</code> from <code>add x y = x + y</code>
  </p>
</div>

<style>
  :global(body) {
    font-family: system-ui, sans-serif;
    margin: 0;
    padding: 3rem 1rem;
    background: #f4f1ec;
    color: #222;
  }
  .demo {
    max-width: 34rem;
    margin: 0 auto;
    background: #fff;
    border-radius: 12px;
    padding: 2rem;
    box-shadow: 0 4px 24px rgba(0, 0, 0, 0.08);
  }
  h1 {
    margin: 0 0 0.25rem;
  }
  .lede {
    margin-top: 0;
    color: #666;
  }
  section {
    margin: 1.75rem 0;
    padding-top: 0.5rem;
    border-top: 1px solid #eee;
  }
  .row {
    display: flex;
    align-items: center;
    gap: 0.75rem;
    flex-wrap: wrap;
  }
  h2 {
    font-size: 1rem;
    text-transform: uppercase;
    letter-spacing: 0.08em;
    color: #666;
  }
  .value {
    font-size: 2rem;
    font-weight: 700;
    font-variant-numeric: tabular-nums;
  }
  button {
    font-size: 1rem;
    padding: 0.5rem 1rem;
    border: 1px solid #ccc;
    border-radius: 8px;
    background: #fff;
    cursor: pointer;
  }
  button:hover {
    background: #f0ecf7;
    border-color: #7c5cbf;
  }
  label {
    display: inline-flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.9rem;
    color: #555;
  }
  input,
  select {
    font-size: 0.95rem;
    padding: 0.35rem 0.5rem;
    border: 1px solid #ccc;
    border-radius: 6px;
  }
  p {
    margin: 0.5rem 0;
  }
  .foot {
    color: #888;
    font-size: 0.9rem;
    border-top: 1px solid #eee;
    padding-top: 1rem;
  }
  strong {
    color: #5a3fb5;
  }
</style>
