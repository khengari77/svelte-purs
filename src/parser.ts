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
 * Renders a synthetic `svelteReactive_<name>` helper declaration. Helpers with
 * `read` dependencies get a concrete arrow signature built from the decl's
 * declared inner type (`ReactiveVar Int` -> `Int -> ... -> Int`); without it
 * `purs` would generalize the fresh parameters to a `Semiring a => ...` type
 * and emit a typeclass-dict-taking function that Svelte cannot call directly.
 */
export function buildHelperSource(decl: ReactiveDecl): string {
  const binding =
    decl.reads.length === 0
      ? `${decl.helperName} = ${decl.tailExpr}`
      : `${decl.helperName} ${decl.reads.map((r) => r.boundVar).join(" ")} = ${decl.tailExpr}`;
  if (decl.reads.length === 0 || !decl.declaredType) return binding;
  const inner = reactiveInnerType(decl.declaredType);
  if (!inner) return binding;
  const arrow: string = decl.reads.map(() => inner).join(" -> ");
  return `${decl.helperName} :: ${arrow} -> ${inner}\n${binding}`;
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
