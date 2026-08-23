import type { ReactiveDecl, ReactiveRead } from "./types.js";

const RESERVED_LEADING_WORDS = new Set([
  "data",
  "type",
  "newtype",
  "class",
  "instance",
  "derive",
  "foreign",
  "import",
  "module",
  "infixl",
  "infixr",
  "infix",
]);

export type Chunk =
  | { kind: "binding"; name: string; text: string; params: string[] }
  | { kind: "other"; text: string };

/**
 * Splits a PureScript source fragment into top-level chunks using the
 * offside rule: a line whose first character is non-whitespace starts a
 * new chunk; anything indented or blank continues the previous one. This
 * is not a full PureScript parser, but it's enough to locate declaration
 * boundaries for the restricted DSL subset this preprocessor understands.
 */
export function splitTopLevelChunks(source: string): string[] {
  const lines = source.split("\n");
  const chunks: string[] = [];
  let current: string[] = [];
  for (const line of lines) {
    const startsTopLevel = /^\S/.test(line);
    if (startsTopLevel && current.length > 0) {
      chunks.push(current.join("\n"));
      current = [line];
    } else {
      current.push(line);
    }
  }
  if (current.length > 0) chunks.push(current.join("\n"));
  return chunks.filter((c) => c.trim().length > 0);
}

export function classifyChunk(text: string): Chunk {
  const firstWordMatch = text.match(/^\s*([a-zA-Z_][a-zA-Z0-9_']*)/);
  const firstWord = firstWordMatch?.[1];
  if (!firstWord || RESERVED_LEADING_WORDS.has(firstWord)) {
    return { kind: "other", text };
  }
  const firstLine = text.split("\n", 1)[0];
  // A type signature (`name :: Type`) is passthrough-only: the binding
  // chunk (parsed separately, wherever it appears) is what exposes `name`.
  if (/^[a-zA-Z_][a-zA-Z0-9_']*\s*::/.test(firstLine)) {
    return { kind: "other", text };
  }
  // A binding needs a top-level `=` on its first line (`name = ...` or
  // `name arg1 arg2 = ...`); anything else (e.g. a bare guard/where clause
  // fragment) is treated as passthrough since it can't be a fresh decl head.
  if (!/=/.test(firstLine)) {
    return { kind: "other", text };
  }
  const paramMatch = firstLine.match(/^([a-zA-Z_][a-zA-Z0-9_']*)\s*=(.*)$/);
  if (paramMatch) {
    // `name = expr` -- value binding, no parameters.
    return { kind: "binding", name: firstWord, text, params: [] };
  }
  // `name arg1 arg2 = expr` -- function binding whose LHS has parameters.
  const eq = firstLine.indexOf("=");
  const lhs = firstLine.slice(0, eq).trim();
  const lhsParts = lhs.split(/\s+/);
  if (lhsParts.length < 2 || lhsParts[0] !== firstWord) return { kind: "other", text };
  return { kind: "binding", name: firstWord, text, params: lhsParts.slice(1) };
}

function stripLeadingDollar(text: string): string {
  const trimmed = text.trim();
  return trimmed.startsWith("$") ? trimmed.slice(1).trim() : trimmed;
}

/**
 * Extracts the type from a top-level signature chunk (`name :: Type`). Used by
 * both analyzers so the declared Reactivity type stays normalized identically.
 */
export function declaredTypeFromSignature(text: string): string | null {
  const m = text.trim().match(/^[a-zA-Z_][a-zA-Z0-9_']*\s*::\s*(.+)$/s);
  return m ? m[1].trim() : null;
}

/** Strip the `ReactiveVar` wrapper from a declared type; null when it isn't one. */
export function reactiveInnerType(declaredType: string): string | null {
  const t = declaredType.trim();
  const rest = t.startsWith("ReactiveVar") ? t.slice("ReactiveVar".length).trim() : null;
  return rest && rest.length > 0 ? rest : null;
}

/**
 * Fills each read's optional `innerType` from the declared inner type of its
 * source var (`ReactiveVar Int` -> `Int`), when visible in the same fragment.
 * Both analyzers call this so `buildHelperSource` can type each helper
 * parameter from its source rather than assuming the declared output type.
 */
export function inferReadInnerTypes(decls: ReactiveDecl[], declaredTypes: Map<string, string>): void {
  for (const decl of decls) {
    for (const read of decl.reads) {
      const declared = declaredTypes.get(read.sourceVar);
      const inner = declared ? reactiveInnerType(declared) : null;
      if (inner) read.innerType = inner;
    }
  }
}

/** True when the tail is an infix application (space-delimited operator). */
export function tailHasInfixOperator(tailExpr: string): boolean {
  return /\s[!#$%&*+./<=>?@^|~:-]+\s/.test(tailExpr);
}

export interface ImportedName {
  name: string;
  module: string;
  /** Set for the hybrid `import M (a, b) as X` form: PureScript makes the
   * listed names qualified-only (`X.a`), so markup access goes through an
   * eagerly-assembled `X` object rather than bare names. */
  qualifiedBy?: string;
}

export interface NamespaceImport {
  module: string;
  alias: string;
}

export interface Imports {
  /** Unqualified names pulled in by `import M (a, b)`, usable in markup. */
  named: ImportedName[];
  /** Qualified `import M as X` aliases, surfaced as JS namespaces in markup. */
  namespaces: NamespaceImport[];
}

/** The bundle-level export name backing an imported name in markup. */
export function importBindingName(imp: ImportedName): string {
  return imp.qualifiedBy
    ? `svelteImport_${imp.qualifiedBy}_${imp.name}`
    : `svelteImport_${imp.name}`;
}

/**
 * The synthesized-module binding that re-exports an imported name onto the
 * component bundle. Hybrid imports must reference the qualified path
 * (`X.a`) because PureScript keeps those names out of unqualified scope.
 */
export function importReExportLine(imp: ImportedName): string {
  const ref = imp.qualifiedBy ? `${imp.qualifiedBy}.${imp.name}` : imp.name;
  return `${importBindingName(imp)} = ${ref}`;
}

const IMPORT_HEAD_RE =
  /^import\s+([A-Z][A-Za-z0-9_]*(?:\.[A-Za-z0-9_]+)*)(?:\s+as\s+([A-Za-z_][A-Za-z0-9_']*))?/;

const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_']*$/;

/**
 * Records how a fragment pulls in external modules for markup use. `import
 * Data.Cart (pricesTotal)` surfaces `pricesTotal` as a script value; `import
 * Data.Money as Money` surfaces `Money.…` as a JS namespace; the hybrid
 * `import Data.Money (formatPrice) as Money` surfaces `Money.formatPrice`.
 * Basic single-line forms only -- parentheses spanning lines and `hiding`
 * clauses are left to spago and simply won't be available in markup.
 */
export function extractImports(fragment: string): Imports {
  const named: ImportedName[] = [];
  const namespaces: NamespaceImport[] = [];
  for (const rawLine of fragment.split("\n")) {
    const line = rawLine.trim();
    const m = line.match(IMPORT_HEAD_RE);
    if (!m) continue;
    const module = m[1];
    const rest = line.slice(m[0].length).trim();
    if (rest.startsWith("(")) {
      const close = rest.indexOf(")");
      if (close === -1) continue;
      const list = rest.slice(1, close);
      // `import M (a) as X`: PureScript makes `a` qualified-only, so record
      // it under its alias instead of claiming the bare name for markup.
      const tail = rest.slice(close + 1).trim();
      const aliasMatch = tail.match(/^as\s+([A-Za-z_][A-Za-z0-9_']*)$/);
      for (const raw of list.split(",")) {
        const item = raw.trim();
        if (/^[a-z_][a-zA-Z0-9_']*$/.test(item)) {
          named.push(
            aliasMatch && IDENT_RE.test(aliasMatch[1])
              ? { name: item, module, qualifiedBy: aliasMatch[1] }
              : { name: item, module },
          );
        }
      }
      continue;
    }
    if (m[2]) {
      if (IDENT_RE.test(m[2])) namespaces.push({ module, alias: m[2] });
      continue;
    }
  }
  return { named, namespaces };
}

export function overstepWarning(name: string): string {
  return (
    `svelte-purs: "${name}" starts with \`reactive\` but uses a form the restricted ` +
    "DSL cannot translate yet (case/let, conditionals, nested do-blocks or non-`pure` tails). " +
    `It was exported as a plain PureScript value, so Svelte markup is not reactive to it. ` +
    "Supported: `reactive (pure e)`, `reactive $ pure e`, `reactive do { v <- read x; pure e }`."
  );
}

export function operatorSignatureWarning(name: string): string {
  return (
    `svelte-purs: reactive binding "${name}" has no type signature and its tail uses an infix operator. ` +
    "Without `name :: ReactiveVar T` the helper compiles under a typeclass constraint (Semiring/Semigroup/...) " +
    "that JavaScript cannot supply at runtime. Add a signature to make it work."
  );
}

/**
 * Renders a synthetic `svelteReactive_<name>` helper declaration. Helpers with
 * `read` dependencies get a concrete arrow signature so `purs` does not
 * generalize them. Each parameter's type comes from its read source's declared
 * inner type (`read countV :: ReactiveVar Int` -> `Int`) so mixed-type reactive
 * chains compile; without a signature for the binding itself the return type
 * cannot be pinned, so no signature is emitted.
 */
export function buildHelperSource(decl: ReactiveDecl): string {
  const binding =
    decl.reads.length === 0
      ? `${decl.helperName} = ${decl.tailExpr}`
      : `${decl.helperName} ${decl.reads.map((r) => r.boundVar).join(" ")} = ${decl.tailExpr}`;
  if (decl.reads.length === 0 || !decl.declaredType) return binding;
  const ownInner = reactiveInnerType(decl.declaredType);
  if (!ownInner) return binding;
  const argTypes = decl.reads.map((read) => read.innerType ?? ownInner);
  return `${decl.helperName} :: ${[...argTypes, ownInner].join(" -> ")}\n${binding}`;
}

/** Extracts the `<expr>` from a `pure <expr>` (optionally `pure $ <expr>`) tail, to end of line. */
function parsePureTail(afterPure: string): string | null {
  const withoutDollar = stripLeadingDollar(afterPure);
  if (withoutDollar.length === 0) return null;
  return withoutDollar;
}

const READ_BIND_RE = /^\s*([a-zA-Z_][a-zA-Z0-9_']*)\s*<-\s*read\s+([a-zA-Z_][a-zA-Z0-9_'.]*)\s*$/;
const PURE_LINE_RE = /^\s*pure\b(.*)$/s;

function parseDoBlockBody(bodyLines: string[]): { reads: ReactiveRead[]; tailExpr: string } | null {
  const statementLines = bodyLines.filter((l) => l.trim().length > 0);
  if (statementLines.length === 0) return null;

  const reads: ReactiveRead[] = [];
  for (let i = 0; i < statementLines.length - 1; i++) {
    const m = statementLines[i].match(READ_BIND_RE);
    if (!m) return null;
    reads.push({ boundVar: m[1], sourceVar: m[2] });
  }

  const lastLine = statementLines[statementLines.length - 1];
  const pureMatch = lastLine.match(PURE_LINE_RE);
  if (!pureMatch) return null;
  const tailExpr = parsePureTail(pureMatch[1]);
  if (tailExpr === null) return null;

  return { reads, tailExpr };
}

/**
 * Recognizes the restricted reactive DSL subset in a binding chunk's RHS:
 *
 *   name = reactive (pure <expr>)
 *   name = reactive $ pure <expr>
 *   name = reactive do
 *     a <- read x
 *     b <- read y
 *     pure <expr>
 *   name = reactive $ do
 *     ...
 *
 * Returns null for anything else (multi-line tail expressions, `read` of a
 * non-identifier, `let`/`case`/branches inside the do-block, etc.) so the
 * caller falls back to treating the binding as an ordinary compiled export.
 */
export function parseReactiveDecl(chunkText: string, name: string): Omit<ReactiveDecl, "helperName"> | null {
  const lines = chunkText.split("\n");
  // Top-level chunk splitting can leave trailing blank lines; drop them so a
  // single-line `name = reactive (pure expr)` is treated as single-line.
  while (lines.length > 0 && lines[lines.length - 1].trim() === "") lines.pop();
  const headMatch = lines[0].match(/^([a-zA-Z_][a-zA-Z0-9_']*)\s*=\s*(.*)$/);
  if (!headMatch || headMatch[1] !== name) return null;

  const reactiveMatch = headMatch[2].match(/^reactive\b(.*)$/);
  if (!reactiveMatch) return null;
  const afterReactive = reactiveMatch[1].trim();

  // Case: `reactive (pure <expr>)` -- single line, outer parens balance to the end.
  const parenPureMatch = afterReactive.match(/^\(\s*pure\b(.*)\)\s*$/);
  if (parenPureMatch && lines.length === 1) {
    const tailExpr = parsePureTail(parenPureMatch[1]);
    if (tailExpr === null) return null;
    return { name, reads: [], tailExpr };
  }

  // Case: `reactive $ pure <expr>` -- single line.
  const dollarPureMatch = afterReactive.match(/^\$\s*pure\b(.*)$/);
  if (dollarPureMatch && lines.length === 1) {
    const tailExpr = parsePureTail(dollarPureMatch[1]);
    if (tailExpr === null) return null;
    return { name, reads: [], tailExpr };
  }

  // Case: `reactive do` / `reactive $ do`, with the do-block body on the
  // following (more indented) lines of this chunk.
  if (/^\$?\s*do\s*$/.test(afterReactive)) {
    const parsed = parseDoBlockBody(lines.slice(1));
    if (!parsed) return null;
    return { name, reads: parsed.reads, tailExpr: parsed.tailExpr };
  }

  return null;
}
