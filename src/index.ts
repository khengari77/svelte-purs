import { analyzeScript } from "./rewrite.js";
import { findScriptBlocks } from "./blocks.js";
import {
  compileLibModule,
  compilePurescriptModule,
  libModuleArities,
  libModuleInfo,
} from "./compiler.js";
import { generateScript } from "./codegen.js";
import { importBindingName } from "./parser.js";
import { moduleNameForFile } from "./moduleName.js";
import { validateMarkup, type MarkupCallables } from "./markup.js";
import path from "node:path";
import type { AnalyzedScript, MarkupCallableInfo, PreprocessOptions } from "./types.js";

export { analyzeScript, analyzeScriptHeuristic } from "./rewrite.js";
export {
  compilePurescriptModule,
  compileLibModule,
  libModuleArity,
  libModuleInfo,
  libModuleArities,
  PurescriptCompileError,
} from "./compiler.js";
export { validateMarkup } from "./markup.js";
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

const CLOSE_TAG = "</script>";

/** 1-based line number of the position at `offset` in `text` (first line is 1). */
function lineNumberAt(text: string, offset: number): number {
  let line = 1;
  for (let i = 0; i < offset && i < text.length; i++) {
    if (text.charCodeAt(i) === 10) line++;
  }
  return line;
}

/** Index of the first non-whitespace char in `text`, or -1 when it is all whitespace. */
function firstNonWhitespaceIndex(text: string): number {
  return /[^\s]/.exec(text)?.index ?? -1;
}

/** Source line where `content` (a fragment of `full`, starting at `contentOffset`) begins after trimming. */
function startLineForContent(full: string, content: string, contentOffset: number): number {
  const first = firstNonWhitespaceIndex(content);
  return lineNumberAt(full, contentOffset + (first >= 0 ? first : 0));
}

interface TransformResult {
  code: string;
  callables: MarkupCallables;
}

async function transformSource(
  source: string,
  filename: string,
  sourceContentStartLine: number,
  options: PreprocessOptions,
): Promise<TransformResult> {
  const moduleName = moduleNameForFile(filename);
  const analyzed: AnalyzedScript = await analyzeScript(source, moduleName);
  for (const warning of analyzed.warnings ?? []) {
    console.warn(warning);
  }

  const exportNames = [
    ...analyzed.plainNames,
    ...analyzed.reactiveDecls.map((d) => d.helperName),
    ...(analyzed.imports?.named.map(importBindingName) ?? []),
  ];
  const { bundlePath } = await compilePurescriptModule(
    {
      moduleName,
      moduleSource: analyzed.moduleSource,
      exportNames,
      sourceFile: filename,
      sourceContentStartLine,
      sourceBodyLines: source.trim().split("\n").length,
    },
    options,
  );

  const libDir = options.purescriptLibDir ? path.resolve(options.purescriptLibDir) : undefined;
  const importInfos: Record<string, MarkupCallableInfo> = {};
  const namespaceBundles: Record<string, string> = {};
  const namespaceInfos: Record<string, Record<string, MarkupCallableInfo>> = {};
  const callables: MarkupCallables = new Map();

  for (const name of analyzed.functions) {
    const arity = analyzed.functionArities?.[name];
    if (arity !== undefined) callables.set(name, { arity });
  }

  for (const imp of analyzed.imports?.named ?? []) {
    if (!libDir) continue;
    const info = libModuleInfo(libDir, imp.module, imp.name);
    if (!info) continue;
    importInfos[importBindingName(imp)] = info;
    callables.set(imp.qualifiedBy ? `${imp.qualifiedBy}.${imp.name}` : imp.name, info);
  }

  for (const ns of analyzed.imports?.namespaces ?? []) {
    if (!libDir) {
      console.warn(
        `svelte-purs: markup uses import "${ns.module} as ${ns.alias}" (a namespace, e.g. {${ns.alias}.fn(...)}), but no purescriptLibDir is configured. Pass purescriptLibDir so the namespace can be compiled for markup access.`,
      );
      continue;
    }
    try {
      const { bundlePath: libBundlePath } = await compileLibModule(ns.module, options);
      namespaceBundles[ns.alias] = libBundlePath;
      const members = libModuleArities(libDir, ns.module);
      namespaceInfos[ns.alias] = members;
      for (const [name, info] of Object.entries(members)) {
        callables.set(`${ns.alias}.${name}`, info);
      }
    } catch (error) {
      console.warn(
        `svelte-purs: could not compile namespace import "${ns.module} as ${ns.alias}" for markup: ${
          error instanceof Error ? error.message : String(error)
        }`,
      );
    }
  }

  return {
    code: generateScript(analyzed, bundlePath, filename, {
      importInfos,
      localFunctionArities: analyzed.functionArities,
      namespaceBundles,
      namespaceInfos,
    }),
    callables,
  };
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

      // The fragment is copied verbatim into the synthesized module after a
      // fixed header, so spago's line numbers map back through the line where
      // the fragment's first non-blank line sits in this file.
      const contentStartOffset = purescriptBlock.end - purescriptBlock.content.length - CLOSE_TAG.length;
      const transformed = await transformSource(
        purescriptBlock.content,
        input.filename,
        startLineForContent(input.content, purescriptBlock.content, contentStartOffset),
        options,
      );
      for (const warning of validateMarkup(input.content, input.filename, transformed.callables)) {
        console.warn(warning);
      }
      const generated = transformed.code;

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
      // The script hook receives the body alone, so position 0 is line 1.
      const transformed = await transformSource(
        input.content,
        input.filename,
        startLineForContent(input.content, input.content, 0),
        options,
      );
      return { code: transformed.code };
    },
  };
}

export default purescript;