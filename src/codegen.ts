import path from "node:path";
import { importBindingName, type ImportedName } from "./parser.js";
import type { AnalyzedScript, MarkupCallableInfo } from "./types.js";

function toImportSpecifier(componentFilename: string, bundlePath: string): string {
  const rel = path.relative(path.dirname(componentFilename), bundlePath).split(path.sep).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
}

export interface CodegenOptions {
  /** Declared arities of imported names keyed by their bundle binding name
   * (see {@link importBindingName}); `0` = a plain value. Omitted names are
   * assumed to be functions and wrapped in the uncurrying adapter. */
  importArities?: Record<string, number>;
  /** Richer import metadata; takes precedence over {@link importArities}.
   * Constrained entries are not callable from markup. */
  importInfos?: Record<string, MarkupCallableInfo>;
  /** Declared parameter counts for local plain functions. */
  localFunctionArities?: Record<string, number>;
  /** Per-namespace member metadata for qualified imports. */
  namespaceInfos?: Record<string, Record<string, MarkupCallableInfo>>;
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
  const importInfos = opts.importInfos ?? {};
  const localFunctionArities = opts.localFunctionArities ?? {};
  const namespaceInfos = opts.namespaceInfos ?? {};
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

  const infoForBinding = (binding: string): MarkupCallableInfo | undefined => importInfos[binding];
  const arityForBinding = (binding: string): number | undefined => {
    const info = infoForBinding(binding);
    return info ? info.arity : importArities[binding];
  };
  const needsWrap = (binding: string): boolean => {
    const info = infoForBinding(binding);
    if (info?.constrained) return false;
    return arityForBinding(binding) !== 0;
  };
  const callableExpr = (
    value: string,
    binding: string,
    displayName: string,
  ): string => {
    const info = infoForBinding(binding);
    if (info?.constrained) return `__constrained(${JSON.stringify(displayName)})`;
    const arity = arityForBinding(binding);
    if (arity === 0) return value;
    return arity === undefined ? `__uncurry(${value})` : `__uncurry(${value}, ${arity})`;
  };

  const initializers = analyzed.reactiveDecls.filter((d) => d.reads.length === 0);
  const derived = analyzed.reactiveDecls.filter((d) => d.reads.length > 0);
  const hasConstrainedImport =
    named.some((imp) => infoForBinding(importBindingName(imp))?.constrained) ||
    Object.values(namespaceInfos).some((members) =>
      Object.values(members).some((info) => info.constrained),
    );
  const needUncurry =
    analyzed.functions.length > 0 ||
    derived.length > 0 ||
    bareNamed.some((imp) => needsWrap(importBindingName(imp))) ||
    [...qualifiedGroups.values()].some((imps) =>
      imps.some((imp) => needsWrap(importBindingName(imp))),
    ) ||
    namespaces.length > 0;

  const lines: string[] = [];
  if (analyzed.plainNames.length > 0 || helpers.length > 0 || named.length > 0) {
    lines.push(`import * as __purs from ${JSON.stringify(importPath)};`);
  }

  if (needUncurry) {
    lines.push("");
    lines.push("function __uncurry(f, arity) {");
    lines.push("  return function (...args) {");
    lines.push("    let r = f;");
    lines.push("    const count = arity === undefined ? args.length : Math.min(args.length, arity);");
    lines.push("    for (let i = 0; i < count; i++) r = r(args[i]);");
    lines.push("    return r;");
    lines.push("  };");
    lines.push("}");
  }

  if (hasConstrainedImport) {
    lines.push("");
    lines.push("function __constrained(name) {");
    lines.push("  return function () {");
    lines.push("    throw new Error(");
    lines.push('      \'svelte-purs: "\' + name + \'" has type-class constraints and cannot be called from markup. \' +');
    lines.push('        "Wrap it in a monomorphic function in your purescriptLibDir and import that instead."');
    lines.push("    );");
    lines.push("  };");
    lines.push("}");
  }

  if (analyzed.plainNames.length > 0) {
    if (!needUncurry && !hasConstrainedImport) lines.push("");
    for (const name of analyzed.plainNames) {
      if (analyzed.functions.includes(name)) {
        const arity = localFunctionArities[name];
        lines.push(
          arity === undefined
            ? `const ${name} = __uncurry(__purs.${name});`
            : `const ${name} = __uncurry(__purs.${name}, ${arity});`,
        );
      } else {
        lines.push(`const ${name} = __purs.${name};`);
      }
    }
  }

  if (bareNamed.length > 0) {
    lines.push("");
    for (const imp of bareNamed) {
      const binding = importBindingName(imp);
      lines.push(`const ${imp.name} = ${callableExpr(`__purs.${binding}`, binding, imp.name)};`);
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
      const binding = importBindingName(imp);
      return `${imp.name}: ${callableExpr(`__purs.${binding}`, binding, `${alias}.${imp.name}`)}`;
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
    const members = namespaceInfos[ns.alias] ?? {};
    const arities: Record<string, number> = {};
    const constrained: string[] = [];
    for (const [name, info] of Object.entries(members)) {
      if (info.constrained) constrained.push(name);
      else arities[name] = info.arity;
    }
    lines.push("");
    lines.push(`import * as ${ns.alias}_ns from ${JSON.stringify(importSpec)};`);
    lines.push(`const ${ns.alias} = {};`);
    lines.push(`const ${ns.alias}_arity = ${JSON.stringify(arities)};`);
    lines.push(`const ${ns.alias}_constrained = new Set(${JSON.stringify(constrained)});`);
    lines.push(`for (const k of Object.keys(${ns.alias}_ns)) {`);
    lines.push(`  const v = ${ns.alias}_ns[k];`);
    lines.push(`  if (typeof v !== "function") { ${ns.alias}[k] = v; continue; }`);
    lines.push(
      `  if (${ns.alias}_constrained.has(k)) { ${ns.alias}[k] = __constrained(${JSON.stringify(ns.alias)} + "." + k); continue; }`,
    );
    lines.push(
      `  ${ns.alias}[k] = ${ns.alias}_arity[k] === 0 ? v : __uncurry(v, ${ns.alias}_arity[k]);`,
    );
    lines.push(`}`);
  }

  return `${lines.join("\n")}\n`;
}
