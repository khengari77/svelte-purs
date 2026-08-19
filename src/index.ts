import { analyzeScript } from "./rewrite.js";
import { compilePurescriptModule } from "./compiler.js";
import { generateScript } from "./codegen.js";
import { moduleNameForFile } from "./moduleName.js";
import type { AnalyzedScript, PreprocessOptions } from "./types.js";

export { analyzeScript, analyzeScriptHeuristic } from "./rewrite.js";
export { compilePurescriptModule, compileLibModule, PurescriptCompileError } from "./compiler.js";
export { generateScript } from "./codegen.js";
export { moduleNameForFile } from "./moduleName.js";
export { purescriptLib } from "./vite.js";
export type { PurescriptLibOptions } from "./vite.js";
export type { AnalyzedScript, PreprocessOptions, ReactiveDecl, ReactiveRead } from "./types.js";

interface ScriptPreprocessInput {
  content: string;
  attributes: Record<string, string | boolean>;
  filename?: string;
}

interface MarkupPreprocessInput {
  content: string;
  filename?: string;
}

interface PreprocessResult {
  code: string;
}

async function transformSource(source: string, filename: string, options: PreprocessOptions): Promise<string> {
  const moduleName = moduleNameForFile(filename);
  const analyzed: AnalyzedScript = await analyzeScript(source, moduleName);
  const { bundlePath } = await compilePurescriptModule(
    {
      moduleName,
      moduleSource: analyzed.moduleSource,
      exportNames: [...analyzed.plainNames, ...analyzed.reactiveDecls.map((d) => d.helperName)],
    },
    options,
  );
  return generateScript(analyzed, bundlePath, filename);
}

interface ScriptBlock {
  /** Raw attribute string including the leading space, e.g. ` lang="purescript"`. */
  attrs: string;
  content: string;
  start: number;
  end: number;
  moduleContext: boolean;
  isPurescript: boolean;
}

const SCRIPT_OPEN_RE = /<script\b([^>]*)>/g;
const SCRIPT_CLOSE = "</script>";

function langIs(attrs: string, lang: string): boolean {
  return new RegExp(`\\blang\\s*=\\s*["']${lang}["']`).test(attrs);
}

function hasModuleContext(attrs: string): boolean {
  return /\bcontext\s*=\s*["']module["']/.test(attrs);
}

/** Locates every `<script>...</script>` block in component source. */
function findScriptBlocks(content: string): ScriptBlock[] {
  const blocks: ScriptBlock[] = [];
  SCRIPT_OPEN_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SCRIPT_OPEN_RE.exec(content))) {
    const attrs = match[1];
    const contentStart = match.index + match[0].length;
    const closeIdx = content.indexOf(SCRIPT_CLOSE, contentStart);
    if (closeIdx === -1) break;
    blocks.push({
      attrs,
      content: content.slice(contentStart, closeIdx),
      start: match.index,
      end: closeIdx + SCRIPT_CLOSE.length,
      moduleContext: hasModuleContext(attrs),
      isPurescript: langIs(attrs, "purescript"),
    });
  }
  return blocks;
}

const MISSING_FILENAME_ERROR =
  'svelte-purs: a component using "<script lang=\\"purescript\\">" must be processed with a filename.';

/** A Svelte preprocessor group that compiles `<script lang="purescript">`. */
export function purescript(options: PreprocessOptions = {}) {
  return {
    /**
     * The whole-markup pass. Svelte 4 permits only one instance-level
     * `<script>`, so when a component pairs a `<script lang="purescript">`
     * block with a plain one (for `export let` props, `$:` store bridges or
     * extra imports), this pass runs the PureScript transform, merges the
     * companion script into it, drops the companion tag, and emits a single
     * plain `<script>`. Emitting a *plain* tag (no `lang="purescript"`) also
     * keeps the later `script()` hook from transforming the result twice.
     */
    async markup(input: MarkupPreprocessInput): Promise<PreprocessResult> {
      if (!input.filename) {
        throw new Error(MISSING_FILENAME_ERROR);
      }
      const blocks = findScriptBlocks(input.content);
      const purescriptBlock = blocks.find((b) => b.isPurescript);
      if (!purescriptBlock) {
        return { code: input.content };
      }

      const generated = await transformSource(purescriptBlock.content, input.filename, options);

      const companions = blocks.filter((b) => !b.isPurescript && !b.moduleContext);
      if (companions.length > 1) {
        throw new Error(
          "svelte-purs: a component can only have one instance-level <script> alongside " +
            '<script lang="purescript">. Merge them into a single plain <script>.',
        );
      }
      const companion = companions[0];

      const merged = companion ? `${generated}\n\n${companion.content}` : generated;

      const ops = [
        {
          start: purescriptBlock.start,
          end: purescriptBlock.end,
          replacement: `<script>\n${merged}\n</script>`,
        },
        ...(companion ? [{ start: companion.start, end: companion.end, replacement: "" }] : []),
      ].sort((a, b) => a.start - b.start);

      let code = "";
      let pos = 0;
      for (const op of ops) {
        code += input.content.slice(pos, op.start);
        code += op.replacement ?? input.content.slice(op.start, op.end);
        pos = op.end;
      }
      code += input.content.slice(pos);
      return { code };
    },

    async script(input: ScriptPreprocessInput): Promise<PreprocessResult> {
      const lang = input.attributes?.lang;
      if (typeof lang !== "string" || lang !== "purescript") {
        return { code: input.content };
      }
      if (!input.filename) {
        throw new Error(MISSING_FILENAME_ERROR);
      }
      return { code: await transformSource(input.content, input.filename, options) };
    },
  };
}

export default purescript;