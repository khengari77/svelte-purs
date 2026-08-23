import path from "node:path";
import { importBindingName, type ImportedName } from "./parser.js";
import type { AnalyzedScript } from "./types.js";

function toImportSpecifier(componentFilename: string, bundlePath: string): string {
  const rel = path.relative(path.dirname(componentFilename), bundlePath).split(path.sep).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

export interface CodegenOptions {
  /** Declared arities of imported names keyed by their bundle binding name
   * (see {@link importBindingName}); `0` = a plain value. Omitted names are
   * assumed to be functions and wrapped in the uncurrying adapter. */
  importArities?: Record<string, number>;
  /** Compiled lib bundles (`alias -> bundle path`) for qualified imports. */
  namespaceBundles?: Record<string, string>;
}

/**
 * Assembles the final Svelte-compatible `<script>` body: a namespace import
 * of the compiled+bundled PureScript module, `const` bindings for plain
 * values/functions, a `let` for every zero-dependency reactive var (its
 * initial value), and a `$:` statement for every reactive var that reads
 * others.
 *
 * PureScript functions compile to curried JavaScript, so multi-argument
 * bindings are wrapped in `__uncurry` to permit flat calls from Svelte
 * markup (`add(count, 1)` instead of `add(count)(1)`). Imported lib names
 * (from `import Data.Cart (pricesTotal)`) are re-exported on the bundle as
 * `svelteImport_<name>` and bound here eagerly. Qualified aliases (`import
 * Data.Money as Money`) copy the lib bundle's namespace into a plain object,
 * uncurrying function-valued entries; hybrid `import M (a) as X` lines
 * assemble `X` from per-name re-exports the same way. A Proxy is never used:
 * bundlers freeze module namespaces, and returning wrapped values from a get
 * trap violates the proxy invariant at runtime.
 */
export function generateScript(
  analyzed: AnalyzedScript,
  bundlePath: string,
  componentFilename: string,
  opts: CodegenOptions = {},
): string {
  const importPath = toImportSpecifier(componentFilename, bundlePath);
  const helpers = analyzed.reactiveDecls.map((d) => d.helperName);
  const named = analyzed.imports?.named ?? [];
  const namespaces = analyzed.imports?.namespaces ?? [];
  const importArities = opts.importArities ?? {};
  const namespaceBundles = opts.namespaceBundles ?? {};

  // Hybrid `(a, b) as X` names group under their alias; bare names bind flat.
  const bareNamed = named.filter((imp) => !imp.qualifiedBy);
  const qualifiedGroups = new Map<string, ImportedName[]>();
  for (const imp of named) {
    if (!imp.qualifiedBy) continue;
    const group = qualifiedGroups.get(imp.qualifiedBy) ?? [];
    group.push(imp);
    qualifiedGroups.set(imp.qualifiedBy, group);
  }

  const lines: string[] = [];
  if (analyzed.plainNames.length > 0 || helpers.length > 0 || named.length > 0) {
    lines.push(`import * as __purs from ${JSON.stringify(importPath)};`);
  }

  const initializers = analyzed.reactiveDecls.filter((d) => d.reads.length === 0);
  const derived = analyzed.reactiveDecls.filter((d) => d.reads.length > 0);
  // PureScript functions compile curried, so anything we call from markup goes
  // through the uncurrying adapter. Values proven arity-0 stay plain.
  const namedUncurried = named.filter((imp) => (importArities[importBindingName(imp)] ?? -1) !== 0);
  const needUncurry =
    analyzed.plainNames.length > 0 ||
    derived.some((d) => d.reads.length > 1) ||
    namedUncurried.length > 0 ||
    qualifiedGroups.size > 0 ||
    namespaces.length > 0;

  if (needUncurry) {
    lines.push("");
    lines.push("function __uncurry(f) {");
    lines.push("  return function (...args) {");
    lines.push("    let r = f;");
    lines.push("    for (const a of args) r = r(a);");
    lines.push("    return r;");
    lines.push("  };");
    lines.push("}");
  }

  if (analyzed.plainNames.length > 0) {
    if (!needUncurry) lines.push("");
    for (const name of analyzed.plainNames) {
      if (analyzed.functions.includes(name)) {
        lines.push(`const ${name} = __uncurry(__purs.${name});`);
      } else {
        lines.push(`const ${name} = __purs.${name};`);
      }
    }
  }

  if (bareNamed.length > 0) {
    lines.push("");
    for (const imp of bareNamed) {
      const arity = importArities[importBindingName(imp)];
      lines.push(
        arity === 0
          ? `const ${imp.name} = __purs.${importBindingName(imp)};`
          : `const ${imp.name} = __uncurry(__purs.${importBindingName(imp)});`,
      );
    }
  }

  if (initializers.length > 0) {
    lines.push("");
    for (const decl of initializers) {
      lines.push(`let ${decl.name} = __purs.${decl.helperName};`);
    }
  }

  if (derived.length > 0) {
    lines.push("");
    for (const decl of derived) {
      const args = decl.reads.map((r) => r.sourceVar).join(", ");
      lines.push(`$: ${decl.name} = __uncurry(__purs.${decl.helperName})(${args});`);
    }
  }

  // Hybrid aliases reuse the eager named-export machinery: one plain object
  // assembled from the component bundle's per-name re-exports.
  for (const [alias, imps] of qualifiedGroups) {
    lines.push("");
    const entries = imps.map((imp) => {
      const binding = `__purs.${importBindingName(imp)}`;
      const value =
        importArities[importBindingName(imp)] === 0 ? binding : `__uncurry(${binding})`;
      return `${imp.name}: ${value}`;
    });
    lines.push(`const ${alias} = { ${entries.join(", ")} };`);
  }

  // Pure qualified aliases copy the compiled lib bundle's exports into a plain
  // object. Copying values is what makes this safe: module namespace objects
  // are frozen by bundlers, so wrapping them lazily (a Proxy or getter) would
  // violate the proxy invariant on every function property.
  for (const ns of namespaces) {
    const bundle = namespaceBundles[ns.alias];
    if (!bundle) continue;
    const importSpec = toImportSpecifier(componentFilename, bundle);
    lines.push("");
    lines.push(`import * as ${ns.alias}_ns from ${JSON.stringify(importSpec)};`);
    lines.push(`const ${ns.alias} = {};`);
    lines.push(`for (const k of Object.keys(${ns.alias}_ns)) {`);
    lines.push(
      `  ${ns.alias}[k] = typeof ${ns.alias}_ns[k] === "function" ? __uncurry(${ns.alias}_ns[k]) : ${ns.alias}_ns[k];`,
    );
    lines.push(`}`);
  }

  return `${lines.join("\n")}\n`;
}
