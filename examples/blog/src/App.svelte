<script lang="purescript">
-- Search + tag filtering for a small blog, all in PureScript.
-- `query`/`selectedTag` are *state* reactive vars (rebindable from markup,
-- `bind:value`/`on:click`). `filteredPosts`/`resultCount` are *derived*
-- vars (become `$:` statements). Note that the derived vars have no
-- `:: ReactiveVar T` signature: their `read` sources have different types
-- than the declared value, so an inner-type annotation would mis-type the
-- generated helper. They stay monomorphic anyway, because no
-- typeclass-constrained operators appear in the helper body.

import Data.Array as Array
import Data.String.CodeUnits (contains)
import Data.String.Common (toLower)
import Data.String.Pattern (Pattern(..))

type Post =
  { title :: String
  , excerpt :: String
  , tags :: Array String
  , minutes :: Int
  , updated :: Int
  }

blogPosts :: Array Post
blogPosts =
  [ { title: "Rethinking Reactivity"
    , excerpt: "Signals, stores, and dependent variables — how your framework's notion of state shapes the code you write."
    , tags: [ "svelte", "reactive" ]
    , minutes: 8
    , updated: 18
    }
  , { title: "PureScript on the Frontend"
    , excerpt: "What you get — and what you sign up for — when your view layer is type-checked by a real compiler."
    , tags: [ "purescript", "compilers" ]
    , minutes: 12
    , updated: 17
    }
  , { title: "The Case for Tiny Bundles"
    , excerpt: "esbuild, code-splitting, and why your visitors shouldn't pay for dead code."
    , tags: [ "build", "performance" ]
    , minutes: 6
    , updated: 15
    }
  , { title: "Writing CSS That Scales"
    , excerpt: "Scoped styles, design tokens, and the discipline of deleting more than you add."
    , tags: [ "css", "svelte" ]
    , minutes: 9
    , updated: 12
    }
  , { title: "Notes from a Weekend Compiler"
    , excerpt: "A miniature type system, a weekend, and far too many panics."
    , tags: [ "compilers", "purescript" ]
    , minutes: 15
    , updated: 8
    }
  ]

allTags :: Array String
allTags = Array.nub (Array.concatMap (\post -> post.tags) blogPosts)

containsCI :: String -> String -> Boolean
containsCI needle hay = contains (Pattern (toLower needle)) (toLower hay)

matchesQuery :: String -> Post -> Boolean
matchesQuery q post = containsCI q (post.title <> " " <> post.excerpt)

matchesTag :: String -> Post -> Boolean
matchesTag tag post = tag == "All" || Array.elem tag post.tags

filterBy :: String -> String -> Array Post -> Array Post
filterBy q tag = Array.filter (\post -> matchesQuery q post && matchesTag tag post)

query :: ReactiveVar String
query = reactive (pure "")

selectedTag :: ReactiveVar String
selectedTag = reactive (pure "All")

filteredPosts = reactive do
  q <- read query
  t <- read selectedTag
  pure (filterBy (toLower q) t blogPosts)

resultCount = reactive do
  fs <- read filteredPosts
  pure (Array.length fs)
</script>

<main class="blog">
  <header>
    <h1>io-section</h1>
    <p class="lede">Filtering a few posts with logic written in <strong>PureScript</strong>.</p>
  </header>

  <section class="toolbar">
    <input
      type="search"
      placeholder="Search posts…"
      bind:value={query}
      aria-label="Search posts"
    />
    <div class="chips" role="group" aria-label="Filter by tag">
      <button class:active={selectedTag === "All"} on:click={() => (selectedTag = "All")}>All</button>
      {#each allTags as tag}
        <button class:active={tag === selectedTag} on:click={() => (selectedTag = tag)}>{tag}</button>
      {/each}
    </div>
  </section>

  <p class="count" aria-live="polite">
    {resultCount} {resultCount === 1 ? "post" : "posts"} shown
  </p>

  {#if resultCount === 0}
    <p class="empty">No posts match your search.</p>
  {/if}

  <ul class="posts">
    {#each filteredPosts as post}
      <li class="post">
        <h2>{post.title}</h2>
        <p class="meta">{post.minutes} min read · updated day {post.updated}</p>
        <p>{post.excerpt}</p>
        <ul class="tags">
          {#each post.tags as tag}
            <li>{tag}</li>
          {/each}
        </ul>
      </li>
    {/each}
  </ul>
</main>

<style>
  :global(body) {
    font-family: system-ui, sans-serif;
    margin: 0;
    padding: 3rem 1rem;
    background: #22222b;
    color: #e8e8ee;
  }
  .blog {
    max-width: 40rem;
    margin: 0 auto;
  }
  header {
    margin-bottom: 1.5rem;
  }
  h1 {
    margin: 0 0 0.25rem;
    font-size: 2rem;
    letter-spacing: -0.02em;
  }
  .lede {
    margin: 0;
    color: #9a9aa8;
  }
  strong {
    color: #b79cff;
  }
  .toolbar {
    display: flex;
    flex-direction: column;
    gap: 0.75rem;
    margin-bottom: 1rem;
  }
  input[type="search"] {
    font-size: 1rem;
    padding: 0.6rem 0.75rem;
    border: 1px solid #3c3c48;
    border-radius: 8px;
    background: #2b2b35;
    color: #e8e8ee;
  }
  input[type="search"]:focus {
    outline: none;
    border-color: #7c5cbf;
  }
  .chips {
    display: flex;
    flex-wrap: wrap;
    gap: 0.4rem;
  }
  .chips button {
    font-size: 0.85rem;
    padding: 0.35rem 0.7rem;
    border: 1px solid #3c3c48;
    border-radius: 999px;
    background: #2b2b35;
    color: #c6c6d2;
    cursor: pointer;
  }
  .chips button:hover {
    border-color: #7c5cbf;
  }
  .chips button.active {
    background: #7c5cbf;
    border-color: #7c5cbf;
    color: #fff;
  }
  .count {
    color: #9a9aa8;
    font-size: 0.9rem;
    margin: 0 0 0.75rem;
  }
  .empty {
    color: #9a9aa8;
    font-style: italic;
  }
  ul.posts {
    list-style: none;
    margin: 0;
    padding: 0;
    display: grid;
    gap: 0.75rem;
  }
  li.post {
    background: #2b2b35;
    border: 1px solid #3c3c48;
    border-radius: 10px;
    padding: 1rem 1.25rem;
  }
  li.post h2 {
    margin: 0 0 0.25rem;
    font-size: 1.15rem;
  }
  .meta {
    margin: 0 0 0.5rem;
    font-size: 0.8rem;
    color: #8a8a98;
    text-transform: uppercase;
    letter-spacing: 0.05em;
  }
  li.post p {
    margin: 0 0 0.5rem;
    line-height: 1.5;
  }
  ul.tags {
    list-style: none;
    margin: 0;
    padding: 0;
    display: flex;
    gap: 0.4rem;
  }
  ul.tags li {
    font-size: 0.75rem;
    padding: 0.2rem 0.5rem;
    border-radius: 999px;
    background: #1f1f27;
    color: #b79cff;
  }
</style>