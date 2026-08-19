export interface ReactiveRead {
  /** The name bound in `boundVar <- read sourceVar`. */
  boundVar: string;
  /** The reactive variable being read. Must be a simple identifier. */
  sourceVar: string;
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
