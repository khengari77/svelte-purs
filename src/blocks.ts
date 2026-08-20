import { Parser } from "htmlparser2";

export interface ScriptBlock {
  /** Raw attribute string including the leading space, e.g. ` lang="purescript"`. */
  attrs: string;
  /** Raw text between the open and close tags. */
  content: string;
  /** Index of the `<script` open tag's `<`. */
  start: number;
  /** Index just past the close tag's `>`. */
  end: number;
  moduleContext: boolean;
  isPurescript: boolean;
}

const SCRIPT_TAG = "script";

function langIs(attrs: string, lang: string): boolean {
  return new RegExp(`\\blang\\s*=\\s*["']${lang}["']`).test(attrs);
}

function hasModuleContext(attrs: string): boolean {
  return /\bcontext\s*=\s*["']module["']/.test(attrs);
}

/**
 * Legacy regex scanner kept as a fallback only. It scans `<script` openings
 * across the whole file, including inside script bodies, so a literal
 * `<script` in a comment or string is misdetected as a new block. Prefer the
 * htmlparser2 path below.
 */
function findScriptBlocksRegex(content: string): ScriptBlock[] {
  const blocks: ScriptBlock[] = [];
  const re = /<script\b([^>]*)>/g;
  re.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = re.exec(content))) {
    const attrs = match[1];
    const contentStart = match.index + match[0].length;
    const closeIdx = content.indexOf("</script>", contentStart);
    if (closeIdx === -1) break;
    blocks.push({
      attrs,
      content: content.slice(contentStart, closeIdx),
      start: match.index,
      end: closeIdx + "</script>".length,
      moduleContext: hasModuleContext(attrs),
      isPurescript: langIs(attrs, "purescript"),
    });
  }
  return blocks;
}

interface OpenScript {
  /** Raw attribute string including the leading space. */
  attrs: string;
  /** Index of the `<` of the `<script` open tag. */
  tagStart: number;
  /** Index of the `>` closing the open tag. */
  tagEnd: number;
}

/**
 * Locates every `<script>` element using a proper HTML tokenizer. Script
 * elements are raw text, so their bodies are never re-scanned: a literal
 * `<script` inside a PureScript comment or JavaScript string can never be
 * mistaken for a new block (the reported HIGH bug), and the first
 * `</script>` closes the element exactly as browsers do.
 */
function findScriptBlocksParsed(content: string): ScriptBlock[] | null {
  const blocks: ScriptBlock[] = [];
  let open: OpenScript | null = null;
  try {
    const parser = new Parser(
      {
        onopentag(name) {
          if (name.toLowerCase() !== SCRIPT_TAG) return;
          // `parser.startIndex` points at the `<`; the tag name is exactly
          // `<script` for both lower- and upper-case spellings.
          open = {
            attrs: content.slice(parser.startIndex + ("<" + SCRIPT_TAG).length, parser.endIndex),
            tagStart: parser.startIndex,
            tagEnd: parser.endIndex,
          };
        },
        onclosetag(name) {
          if (name.toLowerCase() !== SCRIPT_TAG || !open) return;
          blocks.push({
            attrs: open.attrs,
            content: content.slice(open.tagEnd + 1, parser.startIndex),
            start: open.tagStart,
            end: parser.endIndex + 1,
            moduleContext: hasModuleContext(open.attrs),
            isPurescript: langIs(open.attrs, "purescript"),
          });
          open = null;
        },
      },
      { xmlMode: false },
    );
    parser.write(content);
    parser.end();
  } catch {
    return null;
  }
  return blocks;
}

/** Locates every `<script>...</script>` block in component source. */
export function findScriptBlocks(content: string): ScriptBlock[] {
  if (!/<script\b/i.test(content)) return [];
  const parsed = findScriptBlocksParsed(content);
  return parsed ?? findScriptBlocksRegex(content);
}