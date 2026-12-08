import Parser from "tree-sitter";
import {
  buildHelperSource,
  declaredTypeFromSignature,
  extractImports,
  importReExportLine,
  inferReadInnerTypes,
  monadicReactiveWarning,
  operatorSignatureWarning,
  overstepWarning,
  spliceLetChain,
  tailHasInfixOperator,
} from "./parser.js";
import type { AnalyzedScript, ReactiveDecl, ReactiveRead } from "./types.js";

// The grammar's node binding loads its language object as the module export.
// Its static typing describes `{ language, nodeTypeInfo }`, which is what the
// tree-sitter runtime's `Parser.Language` expects. We import it dynamically so
// that an unsupported platform (or a failed native install) downgrades the
// preprocessor to the heuristic parser instead of crashing at import time.
type PurescriptGrammar = typeof import("tree-sitter-purescript");

const DEFAULT_HEADER = ["import Prelude", "import Svelte.Reactive (SvelteM, ReactiveVar, read, reactive)"].join("\n");

let parserPromise: Promise<Parser | null> | null = null;

function loadTsParser(): Promise<Parser | null> {
  if (parserPromise === null) {
    parserPromise = (async () => {
      try {
        const grammarModule = (await import("tree-sitter-purescript")) as unknown as {
          default?: PurescriptGrammar;
        };
        const grammar = grammarModule.default ?? (grammarModule as unknown);
        const parser = new Parser();
        parser.setLanguage(grammar as Parser.Language);
        return parser;
      } catch {
        return null;
      }
    })();
  }
  return parserPromise;
}

/** Returns true when the tree-sitter binding is usable in this process. */
export async function treeSitterAvailable(): Promise<boolean> {
  return (await loadTsParser()) !== null;
}

function headName(n: { text: string }): string {
  return n.text.trim();
}

const isDollarOperator = (n: { type: string; text: string }): boolean =>
  n.type === "operator" && n.text.trim() === "$";

const isExp = (n: { type: string }): boolean => n.type.startsWith("exp_");

/**
 * Walks the outermost application/`$` spine of an expression and returns the
 * leftmost `exp_name` node. For `reactive $ pure 0` that is the `reactive`
 * name node; for arbitrary infix expressions (e.g. `x + y`) it returns null.
 */
function leftSpineHead(n: Parser.SyntaxNode): Parser.SyntaxNode | null {
  if (n.type === "exp_name") {
    return n.namedChildren[0] ?? n;
  }
  if (n.type === "exp_apply") {
    const first = n.namedChildren[0];
    return first ? leftSpineHead(first) : null;
  }
  if (n.type === "exp_infix") {
    const op = n.namedChildren.find(isDollarOperator);
    if (!op) return null;
    return leftSpineHead(n.namedChildren[0]);
  }
  return null;
}

function spineName(n: Parser.SyntaxNode): string | null {
  const head = leftSpineHead(n);
  return head ? headName(head) : null;
}

/** The argument node immediately following a `reactive` spine head. */
function reactiveArgument(rhs: Parser.SyntaxNode): Parser.SyntaxNode | null {
  if (rhs.type === "exp_apply") {
    const args = rhs.namedChildren.slice(1);
    return args.length === 1 ? args[0] : null;
  }
  if (rhs.type === "exp_infix") {
    const opIndex = rhs.namedChildren.findIndex(isDollarOperator);
    if (opIndex === -1) return null;
    const after = rhs.namedChildren.slice(opIndex + 1);
    return after.length === 1 ? after[0] : null;
  }
  return null;
}

function extractReactiveBind(stmt: Parser.SyntaxNode, source: string): ReactiveRead | null {
  const bindPattern = stmt.namedChildren.find((c) => c.type === "bind_pattern");
  if (!bindPattern) return null;
  const pattern = bindPattern.namedChildren.find((c) => c.type.startsWith("pat"));
  if (!pattern || pattern.type !== "pat_name") return null;
  const boundVar = pattern.text.trim();
  const rhs = bindPattern.namedChildren.find(isExp);
  if (!rhs) return null;
  // Restricted form: `boundVar <- read sourceVar`
  if (rhs.type !== "exp_apply" || spineName(rhs) !== "read") return null;
  const args = rhs.namedChildren.slice(1);
  if (args.length !== 1 || args[0].type !== "exp_name") return null;
  const sourceVar = args[0].text.trim();
  if (!/^[a-zA-Z_][a-zA-Z0-9_']*$/.test(sourceVar)) return null;
  return { boundVar, sourceVar };
}

/** The pure-headed tail expression, in `pure <expr>` / `pure $ <expr>` form. */
function tailFromPure(n: Parser.SyntaxNode, source: string): string | null {
  const head = leftSpineHead(n);
  if (!head) return null;
  const tail = source.slice(head.endIndex, n.endIndex).trim().replace(/^\$+\s*/, "").trim();
  return tail.length > 0 ? tail : null;
}

interface ExtractedReactive {
  reads: ReactiveRead[];
  /** Single-line `let p = e` do-steps, in source order; spliced onto the tail. */
  lets?: string[];
  tailExpr: string;
  /** The final expression contains `pure` inside it (monadic-style branches):
   * untranslatable by the generated plain function; callers demote with a
   * targeted diagnostic. */
  monadicTail?: boolean;
}

/** Translates a parsed `reactive <arg>` expression for the restricted DSL. */
function extractReactive(arg: Parser.SyntaxNode, source: string): ExtractedReactive | null {
  if (arg.type === "exp_parens") {
    const inner = arg.namedChildren[0];
    if (!inner || spineName(inner) !== "pure") return null;
    const tailExpr = tailFromPure(inner, source);
    if (tailExpr === null) return null;
    return { reads: [], tailExpr };
  }

  if (arg.type === "exp_apply" || arg.type === "exp_infix") {
    // `reactive $ pure 0` / `reactive $ pure $ x`: the arg is a pure-headed
    // expression with no surrounding parentheses.
    if (spineName(arg) !== "pure") return null;
    const tailExpr = tailFromPure(arg, source);
    if (tailExpr === null) return null;
    return { reads: [], tailExpr };
  }

  if (arg.type === "exp_do") {
    const statements = arg.namedChildren.filter((c) => c.type === "statement");
    if (statements.length === 0) return null;
    const reads: ReactiveRead[] = [];
    const lets: string[] = [];
    for (const stmt of statements.slice(0, -1)) {
      const read = extractReactiveBind(stmt, source);
      if (read) {
        reads.push(read);
        continue;
      }
      // `let p = e` step: keep verbatim for the let-chain splice. In do
      // position the grammar emits a bare `let` node; `exp_let_in` is its
      // expression-level spelling.
      const letNode = stmt.namedChildren.find((c) => c.type === "let" || c.type === "exp_let_in");
      if (letNode) {
        lets.push(letNode.text.trim().replace(/^let\s+/, ""));
        continue;
      }
      return null; // monadic bind or anything else -> generic overstep
    }

    const lastStmt = statements[statements.length - 1];
    const lastExp = lastStmt.namedChildren.find(isExp);
    if (lastExp && spineName(lastExp) === "pure") {
      const tail = tailFromPure(lastExp, source);
      if (tail === null) return null;
      return { reads, lets, tailExpr: spliceLetChain(lets, tail) };
    }
    // Arbitrary final expression (case/if/multi-line). `pure` inside it means
    // monadic-style code the helper cannot reproduce faithfully.
    const raw = lastStmt.text.trim();
    if (/\bpure\b/.test(raw)) {
      return { reads, lets: [], tailExpr: "", monadicTail: true };
    }
    return { reads, lets, tailExpr: spliceLetChain(lets, raw) };
  }

  return null;
}

interface TsBinding {
  name: string;
  text: string;
  patternCount: number;
  reactive: ExtractedReactive | null;
  /** True when the RHS is `reactive ...` but not a translatable form (case,
   * let, non-`pure` tail, missing arg): the binding was demoted to a plain
   * export, which users should know about. */
  reactiveOverstep: boolean;
  declaredType?: string;
}

/** Describes a top-level `function` node. */
function describeFunction(
  node: Parser.SyntaxNode,
  source: string,
  declaredType?: string,
): TsBinding | null {
  const kids = node.namedChildren;
  const name = kids.find((k) => k.type === "variable")?.text.trim();
  if (!name) return null;
  const patterns = kids.find((k) => k.type === "patterns");
  const patternCount = patterns
    ? patterns.namedChildren.filter((c) => c.type.startsWith("pat")).length
    : 0;
  const rhs = kids[kids.length - 1];
  if (rhs && isExp(rhs) && spineName(rhs) === "reactive") {
    const arg = reactiveArgument(rhs);
    if (arg) {
      const reactive = extractReactive(arg, source);
      if (reactive)
        return { name, text: node.text, patternCount, reactive, reactiveOverstep: false, declaredType };
    }
    return { name, text: node.text, patternCount, reactive: null, reactiveOverstep: true, declaredType };
  }
  return { name, text: node.text, patternCount, reactive: null, reactiveOverstep: false, declaredType };
}

const helperName = (name: string): string => `svelteReactive_${name}`;

/**
 * Analyzes a raw `<script lang="purescript">` fragment using the
 * tree-sitter-purescript grammar. Returns null when the binding is
 * unavailable so callers can fall back to the heuristic parser.
 */
export async function analyzeScriptWithTreeSitter(
  fragment: string,
  moduleName: string,
): Promise<AnalyzedScript | null> {
  const parser = await loadTsParser();
  if (parser === null) return null;

  const tree = parser.parse(fragment);
  const root = tree.rootNode;

  const reactiveDecls: ReactiveDecl[] = [];
  const plainNames: string[] = [];
  const functions: string[] = [];
  const functionArities: Record<string, number> = {};
  const seenPlain = new Set<string>();
  const declaredTypes = new Map<string, string>();
  const warnings: string[] = [];

  for (const node of root.namedChildren) {
    if (!node.isNamed || node.hasError) continue;
    if (node.type === "signature") {
      const variable = node.namedChildren.find((c) => c.type === "variable");
      if (variable) {
        const declared = declaredTypeFromSignature(node.text);
        if (declared !== null) declaredTypes.set(variable.text.trim(), declared);
      }
      continue;
    }
    if (node.type !== "function") continue;

    const nodeName =
      node.namedChildren.find((c) => c.type === "variable")?.text.trim() ?? "";
    const binding = describeFunction(node, fragment, declaredTypes.get(nodeName));
    if (!binding) continue;

    if (binding.reactive && !binding.reactive.monadicTail) {
      reactiveDecls.push({
        name: binding.name,
        helperName: helperName(binding.name),
        reads: binding.reactive.reads,
        tailExpr: binding.reactive.tailExpr,
        declaredType: binding.declaredType,
      });
    } else {
      if (binding.reactive?.monadicTail) warnings.push(monadicReactiveWarning(binding.name));
      else if (binding.reactiveOverstep) warnings.push(overstepWarning(binding.name));
      if (!seenPlain.has(binding.name)) {
        seenPlain.add(binding.name);
        plainNames.push(binding.name);
        if (binding.patternCount > 0) {
          functions.push(binding.name);
          functionArities[binding.name] = binding.patternCount;
        }
      }
    }
  }

  inferReadInnerTypes(reactiveDecls, declaredTypes);
  for (const decl of reactiveDecls) {
    if (decl.reads.length > 0 && !decl.declaredType && tailHasInfixOperator(decl.tailExpr)) {
      warnings.push(operatorSignatureWarning(decl.name));
    }
  }

  // The fragment goes into the synthesized module verbatim (leading/trailing
  // blank lines trimmed) so spago's line numbers map 1:1 back to `<script
  // lang="purescript">` source lines. Rebuilding the body from AST node texts
  // would drop comments and re-space declarations, breaking that mapping.
  const body = fragment.trim();
  const helpers = reactiveDecls.map(buildHelperSource).join("\n\n");
  const imports = extractImports(fragment);
  const reExports = imports.named.map(importReExportLine).join("\n");
  const moduleSource = [
    `module ${moduleName} where`,
    "",
    DEFAULT_HEADER,
    "",
    body.trim(),
    ...(helpers ? ["", helpers] : []),
    ...(reExports ? ["", reExports] : []),
    "",
  ].join("\n");

  return { moduleSource, moduleName, reactiveDecls, plainNames, functions, functionArities, warnings, imports };
}