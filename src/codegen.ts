import path from "node:path";
import type { AnalyzedScript } from "./types.js";

function toImportSpecifier(componentFilename: string, bundlePath: string): string {
  const rel = path.relative(path.dirname(componentFilename), bundlePath).split(path.sep).join("/");
  return rel.startsWith(".") ? rel : `./${rel}`;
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
 * markup (`add(count, 1)` instead of `add(count)(1)`).
 */
export function generateScript(analyzed: AnalyzedScript, bundlePath: string, componentFilename: string): string {
  const importPath = toImportSpecifier(componentFilename, bundlePath);
  const helpers = analyzed.reactiveDecls.map((d) => d.helperName);

  const lines: string[] = [];
  if (analyzed.plainNames.length > 0 || helpers.length > 0) {
    lines.push(`import * as __purs from ${JSON.stringify(importPath)};`);
  }

  const initializers = analyzed.reactiveDecls.filter((d) => d.reads.length === 0);
  const derived = analyzed.reactiveDecls.filter((d) => d.reads.length > 0);
  // Multi-argument PureScript functions (plain or reactive helpers) compile
  // curried, so everything we call must go through the uncurrying adapter.
  const needUncurry =
    analyzed.plainNames.length > 0 || derived.some((d) => d.reads.length > 1);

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

  return `${lines.join("\n")}\n`;
}
