/** What markup needs to know about a callable PureScript binding. */
export interface MarkupCallableInfo {
  /** Visible arguments (top-level `->` arrows). */
  arity: number;
  /** The signature has a top-level `=>` constraint, so JavaScript cannot
   * supply the implicit dictionary arguments. */
  constrained?: boolean;
}

export interface ReactiveRead {
  /** The name bound in `boundVar <- read sourceVar`. */
  boundVar: string;
  /** The reactive variable being read. Must be a simple identifier. */
  sourceVar: string;
  /** The inner type (`ReactiveVar T` -> `T`) of `sourceVar`, when its signature
   * is visible in the same fragment. Lets the synthetic helper type each
   * parameter from its source rather than assuming it matches the result. */
  innerType?: string;
}

export interface ReactiveDecl {
  /** The original PureScript binding name, e.g. `doubled`. */
  name: string;
  /** Name of the synthetic top-level function compiled alongside it, e.g. `svelteReactive_doubled`. */
  helperName: string;
  /** Ordered `read` dependencies; become the helper function's parameters. */
  reads: ReactiveRead[];
  /** Source text of the final `pure <expr>` tail, verbatim (single line). */
  tailExpr: string;
  /** The declared type of the binding (`ReactiveVar Int` from `x :: ReactiveVar Int`),
   * when present. Used to give the synthetic helper a concrete signature so `purs`
   * does not eta-generalize it into a typeclass-dict-taking function. */
  declaredType?: string;
}

export interface AnalyzedScript {
  /** Full PureScript module source, ready to write to disk and compile. */
  moduleSource: string;
  /** The synthesized module name used for the `module ... where` header. */
  moduleName: string;
  reactiveDecls: ReactiveDecl[];
  /** Top-level bindings that are not reactive declarations; imported as-is. */
  plainNames: string[];
  /** Plain bindings that are functions (defined with arguments). PureScript
   * compiles these curried, so codegen wraps them in an uncurrying adapter to
   * allow flat JS calls like `add(count, 1)`. */
  functions: string[];
  /** Number of declared parameters for each entry in {@link functions}, when
   * it can be determined from the binding head. Used to keep adapters safe
   * when PureScript functions are passed to Array callbacks. */
  functionArities?: Record<string, number>;
  /** Non-fatal diagnostics to surface to the author (e.g. a reactive binding
   * that had to be demoted to a plain export). Printed by the preprocessor. */
  warnings?: string[];
  /** Imported names/namespaces that should also be reachable from Svelte
   * markup, not just inside PureScript expressions. Populated only for the
   * single-line import forms the preprocessor understands. Names carrying
   * `qualifiedBy` came from a hybrid `import M (a) as X` line and are only
   * reachable as `X.a` in both PureScript and markup. */
  imports?: {
    named: { name: string; module: string; qualifiedBy?: string }[];
    namespaces: { module: string; alias: string }[];
  };
}

export interface PreprocessOptions {
  /** Directory used to persist the compile workspace and cached bundles. Defaults to `<cwd>/node_modules/.cache/svelte-purs`. */
  cacheDir?: string;
  /** Extra spago registry dependencies available to every component's PureScript, beyond `prelude`. */
  extraDependencies?: string[];
  /** A directory of user-authored `.purs` modules, compiled alongside every
   * component so any of them can `import` the modules. Supports a standard
   * package layout (`<dir>/src/**`) or a bare tree of module files. A
   * component's cached bundle is invalidated whenever the contents of this
   * directory change. */
  purescriptLibDir?: string;
}

export interface CompileResult {
  /** Absolute path to the bundled ESM file, written under the cache dir. */
  bundlePath: string;
}
