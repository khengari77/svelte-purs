import { analyzeScript } from "./rewrite.js";
import { compilePurescriptModule } from "./compiler.js";
import { generateScript } from "./codegen.js";
import { moduleNameForFile } from "./moduleName.js";
import type { AnalyzedScript, PreprocessOptions } from "./types.js";

export { analyzeScript, analyzeScriptHeuristic } from "./rewrite.js";
export { compilePurescriptModule, PurescriptCompileError } from "./compiler.js";
export { generateScript } from "./codegen.js";
export { moduleNameForFile } from "./moduleName.js";
export type { AnalyzedScript, PreprocessOptions, ReactiveDecl, ReactiveRead } from "./types.js";

interface ScriptPreprocessInput {
  content: string;
  attributes: Record<string, string | boolean>;
  filename?: string;
}

interface PreprocessResult {
  code: string;
}

/** A Svelte preprocessor group that compiles `<script lang="purescript">`. */
export function purescript(options: PreprocessOptions = {}) {
  return {
    async script(input: ScriptPreprocessInput): Promise<PreprocessResult> {
      const lang = input.attributes?.lang;
      if (typeof lang !== "string" || lang !== "purescript") {
        return { code: input.content };
      }
      if (!input.filename) {
        throw new Error(
          "svelte-purs: a component using <script lang=\"purescript\"> must be processed with a filename.",
        );
      }

      const moduleName = moduleNameForFile(input.filename);
      const analyzed: AnalyzedScript = await analyzeScript(input.content, moduleName);
      const { bundlePath } = await compilePurescriptModule(
        {
          moduleName,
          moduleSource: analyzed.moduleSource,
          exportNames: [...analyzed.plainNames, ...analyzed.reactiveDecls.map((d) => d.helperName)],
        },
        options,
      );
      return { code: generateScript(analyzed, bundlePath, input.filename) };
    },
  };
}

export default purescript;
