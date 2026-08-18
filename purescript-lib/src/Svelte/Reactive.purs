-- | Types for the reactive DSL recognized by the svelte-purs preprocessor.
-- |
-- | `SvelteM`/`ReactiveVar` have real, runnable Monad semantics (SvelteM is
-- | isomorphic to Identity) so that `purs` can type-check `reactive do ...`
-- | blocks written by users. The preprocessor never executes this code at
-- | runtime, though: it pattern-matches the *source* of `reactive do ...`
-- | definitions and rewrites each one into a plain top-level function of its
-- | `read` dependencies, which is compiled normally and wired into a Svelte
-- | `$:` statement. Keeping the semantics real (rather than just stubs)
-- | means a `reactive` block that doesn't type-check is caught by `purs`
-- | with a normal compiler error, before the preprocessor ever inspects it.
module Svelte.Reactive
  ( SvelteM
  , ReactiveVar
  , read
  , reactive
  ) where

import Prelude

newtype SvelteM a = SvelteM a

instance functorSvelteM :: Functor SvelteM where
  map f (SvelteM a) = SvelteM (f a)

instance applySvelteM :: Apply SvelteM where
  apply (SvelteM f) (SvelteM a) = SvelteM (f a)

instance applicativeSvelteM :: Applicative SvelteM where
  pure = SvelteM

instance bindSvelteM :: Bind SvelteM where
  bind (SvelteM a) f = f a

instance monadSvelteM :: Monad SvelteM

newtype ReactiveVar a = ReactiveVar a

-- | Read the current value of a reactive variable inside a `SvelteM` block.
read :: forall a. ReactiveVar a -> SvelteM a
read (ReactiveVar a) = SvelteM a

-- | Declare a reactive variable from a `SvelteM` computation.
reactive :: forall a. SvelteM a -> ReactiveVar a
reactive (SvelteM a) = ReactiveVar a
