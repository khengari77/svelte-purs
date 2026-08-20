import path from "node:path";
import type { AnalyzedScript } from "./types.js";

function toImportSpecifier(componentFilename: string, bundlePath: string): string {
  const rel = path.relative(path.dirname(componentFilename), bundlePath).split(path.sep).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

export interface CodegenOptions {
  /** Declared arities of imported names (`0` = a plain value). Omitted names
   * are assumed to be functions and wrapped in the uncurrying adapter. */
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
 * `svelteImport_<name>` and bound here; qualified aliases (`import Data.Money
 * as Money`) become JS namespace objects that uncurry on property access.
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

  const lines: string[] = [];
  if (analyzed.plainNames.length > 0 || helpers.length > 0 || named.length > 0) {
    lines.push(`import * as __purs from ${JSON.stringify(importPath)};`);
  }

  const initializers = analyzed.reactiveDecls.filter((d) => d.reads.length === 0);
  const derived = analyzed.reactiveDecls.filter((d) => d.reads.length > 0);
  // PureScript functions compile curried, so anything we call from markup goes
  // through the uncurrying adapter. Values proven arity-0 stay plain.
  const namedUncurried = named.filter((imp) => (importArities[imp.name] ?? -1) !== 0);
  const namespaceCount = namespaces.length;
  const needUncurry =
    analyzed.plainNames.length > 0 ||
    derived.some((d) => d.reads.length > 1) ||
    namedUncurried.length > 0 ||
    namespaceCount > 0;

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

  if (named.length > 0) {
    lines.push("");
    for (const imp of named) {
      const binding = `__purs.svelteImport_${imp.name}`;
      const arity = importArities[imp.name];
      lines.push(
        arity === 0 ? `const ${imp.name} = ${binding};` : `const ${imp.name} = __uncurry(${binding});`,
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

  for (const ns of namespaces) {
    const bundle = namespaceBundles[ns.alias];
    if (!bundle) continue;
    const importSpec = toImportSpecifier(componentFilename, bundle);
    lines.push("");
    lines.push(`import * as ${ns.alias}_ns from ${JSON.stringify(importSpec)};`);
    lines.push(
      `const ${ns.alias} = new Proxy(${ns.alias}_ns, { get: (t, p) => (typeof t[p] === "function" ? __uncurry(t[p]) : t[p]) });`,
    );
  }

  return `${lines.join("\n")}\n`;
}
