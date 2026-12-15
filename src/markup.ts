import { findScriptBlocks } from "./blocks.js";
import { PurescriptCompileError } from "./compiler.js";
import type { MarkupCallableInfo } from "./types.js";

export type MarkupCallables = Map<string, MarkupCallableInfo>;

interface Range {
  start: number;
  end: number;
}

function styleRanges(content: string): Range[] {
  const ranges: Range[] = [];
  const re = /<style\b[^>]*>[\s\S]*?<\/style\s*>/gi;
  for (let m = re.exec(content); m; m = re.exec(content)) {
    ranges.push({ start: m.index, end: m.index + m[0].length });
  }
  return ranges;
}

function commentRanges(content: string): Range[] {
  const ranges: Range[] = [];
  const re = /<!--[\s\S]*?-->/g;
  for (let m = re.exec(content); m; m = re.exec(content)) {
    ranges.push({ start: m.index, end: m.index + m[0].length });
  }
  return ranges;
}

function skippedRanges(content: string): Range[] {
  return [
    ...findScriptBlocks(content).map((b) => ({ start: b.start, end: b.end })),
    ...styleRanges(content),
    ...commentRanges(content),
  ].sort((a, b) => a.start - b.start);
}

function inRange(pos: number, ranges: Range[]): number | null {
  for (const range of ranges) {
    if (pos < range.start) return null;
    if (pos < range.end) return range.end;
  }
  return null;
}

function skipQuoted(text: string, i: number, quote: string): number {
  let j = i + 1;
  while (j < text.length) {
    if (text[j] === "\\") {
      j += 2;
      continue;
    }
    if (text[j] === quote) return j + 1;
    j++;
  }
  return text.length;
}

function regexCanStart(previous: string | null): boolean {
  return previous === null || "([{=,:;!&|?+-*%^~<>".includes(previous);
}

function skipRegex(text: string, i: number): number {
  let j = i + 1;
  let inClass = false;
  while (j < text.length) {
    const c = text[j];
    if (c === "\\") {
      j += 2;
      continue;
    }
    if (c === "[") inClass = true;
    else if (c === "]") inClass = false;
    else if (c === "/" && !inClass) {
      j++;
      while (j < text.length && /[a-z]/i.test(text[j])) j++;
      return j;
    } else if (c === "\n") {
      return j;
    }
    j++;
  }
  return text.length;
}

function skipTrivia(text: string, i: number): number {
  let j = i;
  while (j < text.length) {
    const c = text[j];
    if (/\s/.test(c)) {
      j++;
      continue;
    }
    if (c === "/" && text[j + 1] === "/") {
      const nl = text.indexOf("\n", j + 2);
      j = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (c === "/" && text[j + 1] === "*") {
      const close = text.indexOf("*/", j + 2);
      j = close === -1 ? text.length : close + 2;
      continue;
    }
    break;
  }
  return j;
}

interface ExpressionScan {
  ranges: Range[];
  /** Offset of a `{` whose expression never closes; scanning stopped there. */
  unbalancedAt: number | null;
}

/**
 * Finds the `{...}` expressions Svelte will evaluate, skipping script/style
 * bodies and HTML comments. Balanced braces are found with string, template,
 * comment and regex awareness so `{ fn("}") }` does not close early.
 */
function expressionRanges(content: string): ExpressionScan {
  const skips = skippedRanges(content);
  const ranges: Range[] = [];
  let i = 0;
  while (i < content.length) {
    const skipTo = inRange(i, skips);
    if (skipTo !== null) {
      i = skipTo;
      continue;
    }
    if (content[i] !== "{") {
      i++;
      continue;
    }

    const start = i + 1;
    let depth = 1;
    let j = start;
    let previous: string | null = null;
    while (j < content.length && depth > 0) {
      const c = content[j];
      if (c === "'" || c === '"') {
        j = skipQuoted(content, j, c);
        previous = c;
        continue;
      }
      if (c === "`") {
        j = skipQuoted(content, j, "`");
        previous = "`";
        continue;
      }
      if (c === "/" && content[j + 1] === "/") {
        const nl = content.indexOf("\n", j + 2);
        j = nl === -1 ? content.length : nl + 1;
        continue;
      }
      if (c === "/" && content[j + 1] === "*") {
        const close = content.indexOf("*/", j + 2);
        j = close === -1 ? content.length : close + 2;
        continue;
      }
      if (c === "/" && regexCanStart(previous)) {
        j = skipRegex(content, j);
        previous = "/";
        continue;
      }
      if (c === "{") depth++;
      else if (c === "}") depth--;
      // Whitespace is not a token: after `( ` or `= ` a `/` starts a regex.
      if (!/\s/.test(c)) previous = c;
      j++;
    }
    // No closing brace means no known end, so nothing after this point can
    // be scanned. The caller reports it instead of passing it.
    if (depth !== 0) return { ranges, unbalancedAt: i };
    ranges.push({ start, end: j - 1 });
    i = j;
  }
  return { ranges, unbalancedAt: null };
}

interface CallGroup {
  args: number;
  end: number;
  spread: boolean;
}

/** Parses one parenthesized call group starting at `open`. */
function parseCallGroup(text: string, open: number): CallGroup | null {
  let i = open + 1;
  let paren = 1;
  let bracket = 0;
  let brace = 0;
  let commas = 0;
  let hasValue = false;
  let spread = false;
  let previous: string | null = null;

  while (i < text.length) {
    const c = text[i];
    const atTop = paren === 1 && bracket === 0 && brace === 0;

    if (c === "'" || c === '"') {
      i = skipQuoted(text, i, c);
      if (atTop) hasValue = true;
      previous = c;
      continue;
    }
    if (c === "`") {
      i = skipQuoted(text, i, "`");
      if (atTop) hasValue = true;
      previous = "`";
      continue;
    }
    if (c === "/" && text[i + 1] === "/") {
      const nl = text.indexOf("\n", i + 2);
      i = nl === -1 ? text.length : nl + 1;
      continue;
    }
    if (c === "/" && text[i + 1] === "*") {
      const close = text.indexOf("*/", i + 2);
      i = close === -1 ? text.length : close + 2;
      continue;
    }
    if (c === "/" && regexCanStart(previous)) {
      i = skipRegex(text, i);
      if (atTop) hasValue = true;
      previous = "/";
      continue;
    }

    if (/\s/.test(c)) {
      i++;
      continue;
    }

    if (atTop && text.startsWith("...", i)) spread = true;
    if (atTop) hasValue = true;

    if (c === "(") paren++;
    else if (c === ")") {
      paren--;
      if (paren === 0) {
        const args = hasValue ? commas + 1 : 0;
        return { args, end: i + 1, spread };
      }
    } else if (c === "[") bracket++;
    else if (c === "]") bracket--;
    else if (c === "{") brace++;
    else if (c === "}") brace--;
    else if (c === "," && atTop) commas++;

    previous = c;
    i++;
  }
  return null;
}

interface CallChain {
  args: number;
  end: number;
  spread: boolean;
}

/** Sums a curried call chain: `fn(a, b)(c)` has three argument positions. */
function parseCallChain(text: string, open: number): CallChain | null {
  let total = 0;
  let end = open;
  let spread = false;
  let current: number | null = open;
  while (current !== null) {
    const group = parseCallGroup(text, current);
    if (!group) return null;
    total += group.args;
    spread ||= group.spread;
    end = group.end;
    const next = skipTrivia(text, end);
    current = text[next] === "(" ? next : null;
  }
  return { args: total, end, spread };
}

function lineColumnAt(text: string, offset: number): { line: number; column: number } {
  let line = 1;
  let lineStart = 0;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) {
      line++;
      lineStart = i + 1;
    }
  }
  return { line, column: offset - lineStart + 1 };
}

function isIdentifierStart(c: string): boolean {
  return /[A-Za-z_$]/.test(c);
}

function isIdentifierPart(c: string): boolean {
  return /[A-Za-z0-9_$]/.test(c);
}

function shadowedNames(expressions: Range[], content: string): Set<string> {
  const names = new Set<string>();
  for (const range of expressions) {
    const text = content.slice(range.start, range.end);
    for (const m of text.matchAll(/\bas\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)) names.add(m[1]);
    for (const m of text.matchAll(/\b(?:then|catch)\s+([A-Za-z_$][A-Za-z0-9_$]*)/g)) names.add(m[1]);
    for (const m of text.matchAll(/\blet:([A-Za-z_$][A-Za-z0-9_$]*)/g)) names.add(m[1]);
  }
  return names;
}

function errorAt(
  content: string,
  offset: number,
  filename: string,
  message: string,
): PurescriptCompileError {
  const { line, column } = lineColumnAt(content, offset);
  return new PurescriptCompileError(`${filename}:${line}:${column} - ${message}`);
}

function pluralArgs(n: number): string {
  return n === 1 ? "1 argument" : `${n} arguments`;
}

/**
 * Scans markup expressions for references to known PureScript imports.
 *
 * - Constrained imports cannot receive their dictionaries from JavaScript, so
 *   any reference is a build error.
 * - Direct (or curried) calls are checked against the declared arity. Unknown
 *   arities, spread arguments and optional calls are skipped.
 *
 * This is deliberately a small scanner rather than a JavaScript parser: it only
 * needs call heads and top-level argument counts, and it must not trip over the
 * PureScript script blocks in the same file.
 *
 * Throws on the first error. Returns warnings, one per part of the markup the
 * scanner could not check, so a scan that gave up never reads as a pass.
 */
export function validateMarkup(content: string, filename: string, callables: MarkupCallables): string[] {
  if (callables.size === 0) return [];
  const { ranges: expressions, unbalancedAt } = expressionRanges(content);
  const warnings: string[] = [];
  if (unbalancedAt !== null) {
    const { line, column } = lineColumnAt(content, unbalancedAt);
    warnings.push(
      `${filename}:${line}:${column} - svelte-purs could not find where this markup expression ends, ` +
        "so calls from here to the end of the file were not checked.",
    );
  }
  const blockShadowed = shadowedNames(expressions, content);

  for (const range of expressions) {
    const text = content.slice(range.start, range.end);
    const expressionShadowed = new Set(blockShadowed);
    let i = 0;
    let previous: string | null = null;

    while (i < text.length) {
      const c = text[i];
      if (/\s/.test(c)) {
        i++;
        continue;
      }
      if (c === "'" || c === '"') {
        i = skipQuoted(text, i, c);
        previous = c;
        continue;
      }
      if (c === "`") {
        i = skipQuoted(text, i, "`");
        previous = "`";
        continue;
      }
      if (c === "/" && text[i + 1] === "/") {
        const nl = text.indexOf("\n", i + 2);
        i = nl === -1 ? text.length : nl + 1;
        continue;
      }
      if (c === "/" && text[i + 1] === "*") {
        const close = text.indexOf("*/", i + 2);
        i = close === -1 ? text.length : close + 2;
        continue;
      }
      if (c === "/" && regexCanStart(previous)) {
        i = skipRegex(text, i);
        previous = "/";
        continue;
      }

      if (!isIdentifierStart(c)) {
        previous = c;
        i++;
        continue;
      }

      const start = i;
      i++;
      while (i < text.length && isIdentifierPart(text[i])) i++;
      let name = text.slice(start, i);

      // `x => ...` introduces a local binding, not a reference.
      const afterName = skipTrivia(text, i);
      if (text.startsWith("=>", afterName)) {
        expressionShadowed.add(name);
        previous = name;
        continue;
      }

      let candidate = name;
      let candidateEnd = i;
      const afterDot = skipTrivia(text, i);
      if (text[afterDot] === "." && text[afterDot + 1] !== ".") {
        const memberStart = skipTrivia(text, afterDot + 1);
        if (isIdentifierStart(text[memberStart] ?? "")) {
          let memberEnd = memberStart + 1;
          while (memberEnd < text.length && isIdentifierPart(text[memberEnd])) memberEnd++;
          candidate = `${name}.${text.slice(memberStart, memberEnd)}`;
          candidateEnd = memberEnd;
        }
      }

      const alreadyMember = previous === "." || previous === "?";
      const info = alreadyMember || expressionShadowed.has(name) ? undefined : callables.get(candidate);
      if (!info) {
        previous = text.slice(candidateEnd - 1, candidateEnd);
        i = candidateEnd;
        continue;
      }

      // Object-literal keys (`{ formatPrice: ... }`) are not references.
      const next = skipTrivia(text, candidateEnd);
      const nextChar = text[next] ?? "";
      if (nextChar === ":" && (previous === "{" || previous === ",")) {
        previous = ":";
        i = next + 1;
        continue;
      }

      let optional = false;
      let callOpen = next;
      if (text.startsWith("?.", next)) {
        optional = true;
        callOpen = skipTrivia(text, next + 2);
      }

      if (text[callOpen] === "(") {
        if (info.constrained) {
          throw errorAt(
            content,
            range.start + start,
            filename,
            `${candidate} has type-class constraints and cannot be called from Svelte markup. ` +
              `Wrap it in a monomorphic function in your purescriptLibDir and import that instead.`,
          );
        }
        if (!optional) {
          const chain = parseCallChain(text, callOpen);
          if (chain && !chain.spread && chain.args !== info.arity) {
            throw errorAt(
              content,
              range.start + start,
              filename,
              `${candidate} expects ${pluralArgs(info.arity)}, got ${chain.args}`,
            );
          }
        }
      } else if (info.constrained) {
        throw errorAt(
          content,
          range.start + start,
          filename,
          `${candidate} has type-class constraints and cannot be referenced from Svelte markup. ` +
            `Wrap it in a monomorphic function in your purescriptLibDir and import that instead.`,
        );
      }

      previous = text.slice(candidateEnd - 1, candidateEnd);
      i = candidateEnd;
    }
  }
  return warnings;
}
