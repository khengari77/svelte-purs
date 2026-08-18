import {
  buildHelperSource,
  classifyChunk,
  declaredTypeFromSignature,
  parseReactiveDecl,
  splitTopLevelChunks,
} from "./parser.js";
import { analyzeScriptWithTreeSitter } from "./treeSitter.js";
import type { AnalyzedScript, ReactiveDecl } from "./types.js";

function helperSource(decl: ReactiveDecl): string {
  return buildHelperSource(decl);
}

const DEFAULT_HEADER = ["import Prelude", "import Svelte.Reactive (SvelteM, ReactiveVar, read, reactive)"].join("\n");

/**
 * Heuristic fallback used when the tree-sitter native binding is unavailable.
 * Splits the fragment into top-level chunks with the offside rule and
 * recognizes the restricted reactive DSL with regular expressions. Produces
 * the same {@link AnalyzedScript} shape as the tree-sitter path.
 */
export function analyzeScriptHeuristic(fragment: string, moduleName: string): AnalyzedScript {
  const chunks = splitTopLevelChunks(fragment).map(classifyChunk);

  const reactiveDecls: ReactiveDecl[] = [];
  const plainNames: string[] = [];
  const functions: string[] = [];
  const seenPlain = new Set<string>();
  const declaredTypes = new Map<string, string>();
  for (const chunk of chunks) {
    if (chunk.kind !== "other") continue;
    const m = /^\s*([a-zA-Z_][a-zA-Z0-9_']*)/.exec(chunk.text);
    if (!m) continue;
    const declared = declaredTypeFromSignature(chunk.text);
    if (declared !== null) declaredTypes.set(m[1], declared);
  }

  for (const chunk of chunks) {
    if (chunk.kind !== "binding") continue;
    const parsed = parseReactiveDecl(chunk.text, chunk.name);
    if (parsed) {
      reactiveDecls.push({
        ...parsed,
        helperName: `svelteReactive_${parsed.name}`,
        declaredType: declaredTypes.get(parsed.name),
      });
    } else if (!seenPlain.has(chunk.name)) {
      seenPlain.add(chunk.name);
      plainNames.push(chunk.name);
      if (chunk.params.length > 0) functions.push(chunk.name);
    }
  }

  const body = chunks.map((c) => c.text).join("\n\n");
  const helpers = reactiveDecls.map(helperSource).join("\n\n");
  const moduleSource = [
    `module ${moduleName} where`,
    "",
    DEFAULT_HEADER,
    "",
    body.trim(),
    ...(helpers ? ["", helpers] : []),
    "",
  ].join("\n");

  return { moduleSource, moduleName, reactiveDecls, plainNames, functions };
}

/**
 * Analyzes a raw `<script lang="purescript">` fragment (no `module`/import
 * boilerplate expected) and produces a full, compilable PureScript module
 * plus the metadata the codegen step needs: which bindings are ordinary
 * exports, and which are reactive declarations to translate into `$:`
 * statements.
 *
 * Parsing is driven by the tree-sitter-purescript grammar when available and
 * falls back to a regex/offside-rule parser otherwise.
 *
 * The original `reactive do ...` bindings are always left in the module
 * verbatim (so `purs` still type-checks them against `Svelte.Reactive`); a
 * synthetic `svelteReactive_<name>` helper is appended for each one the DSL
 * parser understands, and it is that helper's compiled JS that codegen
 * actually wires up.
 */
export async function analyzeScript(fragment: string, moduleName: string): Promise<AnalyzedScript> {
  const tsResult = await analyzeScriptWithTreeSitter(fragment, moduleName);
  return tsResult ?? analyzeScriptHeuristic(fragment, moduleName);
}
