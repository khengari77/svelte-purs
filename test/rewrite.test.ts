import { describe, expect, it } from "vitest";
import { analyzeScript, analyzeScriptHeuristic } from "../src/rewrite.js";
import { treeSitterAvailable } from "../src/treeSitter.js";

const COUNTER = `
add :: Int -> Int -> Int
add x y = x + y

count :: ReactiveVar Int
count = reactive (pure 0)

doubled :: ReactiveVar Int
doubled = reactive do
  c <- read count
  pure (c * 2)
`;

describe("analyzeScript", () => {
  it("extracts plain functions, initializer vars and derived vars", async () => {
    const analyzed = await analyzeScript(COUNTER, "SveltePurs.Component.Counter");
    expect(analyzed.reactiveDecls.map((d) => d.name)).toEqual(["count", "doubled"]);
    const count = analyzed.reactiveDecls.find((d) => d.name === "count");
    const doubled = analyzed.reactiveDecls.find((d) => d.name === "doubled");
    expect(count).toMatchObject({ reads: [], tailExpr: "0" });
    expect(doubled).toMatchObject({
      reads: [{ boundVar: "c", sourceVar: "count" }],
      tailExpr: "(c * 2)",
    });
    expect(analyzed.plainNames).toEqual(["add"]);
    expect(analyzed.functions).toEqual(["add"]);
  });

  it("parses the reactive $ do and reactive $ pure spellings", async () => {
    const analyzed = await analyzeScript(
      [
        "one :: ReactiveVar Int",
        "one = reactive $ pure 1",
        "two :: ReactiveVar Int",
        "two = reactive $ do",
        "  v <- read one",
        "  pure (v + 1)",
        "",
      ].join("\n"),
      "SveltePurs.Component.Spellings",
    );
    const one = analyzed.reactiveDecls.find((d) => d.name === "one");
    const two = analyzed.reactiveDecls.find((d) => d.name === "two");
    expect(one).toMatchObject({ reads: [], tailExpr: "1" });
    expect(two).toMatchObject({
      reads: [{ boundVar: "v", sourceVar: "one" }],
      tailExpr: "(v + 1)",
    });
  });

  it("keeps the original reactive bindings and appends helpers for purs", async () => {
    const analyzed = await analyzeScript(COUNTER, "SveltePurs.Component.Counter");
    expect(analyzed.moduleSource).toContain("module SveltePurs.Component.Counter where");
    expect(analyzed.moduleSource).toContain("doubled = reactive do");
    expect(analyzed.moduleSource).toContain("svelteReactive_count = 0");
    expect(analyzed.moduleSource).toContain("svelteReactive_doubled c = (c * 2)");
  });

  it("is deterministic for identical input", async () => {
    const a = await analyzeScript(COUNTER, "SveltePurs.Component.Counter");
    const b = await analyzeScript(COUNTER, "SveltePurs.Component.Counter");
    expect(a.moduleSource).toBe(b.moduleSource);
    expect(a.reactiveDecls).toEqual(b.reactiveDecls);
  });

  it("passes through data/type declarations untouched", async () => {
    const fragment = [
      "data Shape = Circle | Square",
      "size :: Shape -> Int",
      "size Circle = 1",
      "size Square = 2",
      "",
    ].join("\n");
    const analyzed = await analyzeScript(fragment, "SveltePurs.Component.Shapes");
    expect(analyzed.moduleSource).toContain("data Shape = Circle | Square");
    expect(analyzed.plainNames).toEqual(["size"]);
  });

  it("types a mixed-signature chain's helper parameters per read", async () => {
    const fragment = [
      "count :: ReactiveVar Int",
      "count = reactive (pure 0)",
      "name :: ReactiveVar String",
      "name = reactive (pure \"alice\")",
      "msg :: ReactiveVar String",
      "msg = reactive do",
      "  n <- read name",
      "  c <- read count",
      "  pure (show c <> \":\" <> n)",
    ].join("\n");
    const analyzed = await analyzeScript(fragment, "SveltePurs.Component.Mixed");
    const msg = analyzed.reactiveDecls.find((d) => d.name === "msg");
    expect(msg?.reads).toEqual([
      { boundVar: "n", sourceVar: "name", innerType: "String" },
      { boundVar: "c", sourceVar: "count", innerType: "Int" },
    ]);
    expect(analyzed.moduleSource).toContain("svelteReactive_msg :: String -> Int -> String");
  });

  it("records and re-exports imported names for markup, qualified aliases as namespaces", async () => {
    const fragment = [
      "import Data.Cart (pricesTotal, shipping)",
      "import Data.Money as Money",
      "subtotal :: ReactiveVar Int",
      "subtotal = reactive (pure (pricesTotal 100 3))",
    ].join("\n");
    const analyzed = await analyzeScript(fragment, "SveltePurs.Component.Imports");
    expect(analyzed.imports).toEqual({
      named: [
        { name: "pricesTotal", module: "Data.Cart" },
        { name: "shipping", module: "Data.Cart" },
      ],
      namespaces: [{ module: "Data.Money", alias: "Money" }],
    });
    // Both paths emit re-export bindings so the bundle can hand them to markup.
    expect(analyzed.moduleSource).toContain("svelteImport_pricesTotal = pricesTotal");
    expect(analyzed.moduleSource).toContain("svelteImport_shipping = shipping");
  });
});

describe("diagnostics for unsupported reactive forms", () => {
  it("flags a reactive-headed binding the DSL cannot translate (overstep)", async () => {
    const fragment = [
      "dateOf = reactive do",
      "  y <- read year",
      "  v <- someAction y",
      "  pure (show v)",
    ].join("\n");
    const analyzed = await analyzeScript(fragment, "SveltePurs.Component.Overstep");
    expect(analyzed.warnings ?? []).toHaveLength(1);
    expect(analyzed.warnings![0]).toContain("dateOf");
    // It was demoted to a plain export rather than a reactive `$:`.
    expect(analyzed.plainNames).toContain("dateOf");
  });

  it("flags an unsigned derived binding whose tail uses an infix operator", () => {
    const fragment = [
      "a :: ReactiveVar Int",
      "a = reactive (pure 1)",
      "b = reactive do",
      "  x <- read a",
      "  pure (x + 1)",
    ].join("\n");
    const analyzed = analyzeScriptHeuristic(fragment, "SveltePurs.Component.Infix");
    expect(analyzed.warnings ?? []).toHaveLength(1);
    expect(analyzed.warnings![0]).toContain("b");
    expect(analyzed.reactiveDecls.map((d) => d.name)).toEqual(["a", "b"]);
  });

  it("stays silent for a signed operator tail", async () => {
    const fragment = [
      "a :: ReactiveVar Int",
      "a = reactive (pure 1)",
      "b :: ReactiveVar Int",
      "b = reactive do",
      "  x <- read a",
      "  pure (x + 1)",
    ].join("\n");
    const analyzed = await analyzeScript(fragment, "SveltePurs.Component.SignedInfix");
    expect(analyzed.warnings ?? []).toEqual([]);
  });

  it("does not flag case-arm arrows as infix operators", async () => {
    const fragment = [
      "count :: ReactiveVar Int",
      "count = reactive (pure 0)",
      "label = reactive do",
      "  n <- read count",
      "  case n of",
      '    0 -> "zero"',
      '    _ -> "many"',
    ].join("\n");
    const analyzed = await analyzeScript(fragment, "SveltePurs.Component.CaseTail");
    expect(analyzed.warnings ?? []).toEqual([]);
    expect(analyzed.reactiveDecls.map((d) => d.name)).toEqual(["count", "label"]);
  });
});

describe("extended DSL bodies (issue #1): let steps and arbitrary tails", () => {
  const LET_CASE = [
    "count :: ReactiveVar Int",
    "count = reactive (pure 0)",
    "label :: ReactiveVar String",
    "label = reactive do",
    "  n <- read count",
    "  let doubled = n * 2",
    "  pure case doubled of",
    '    0 -> "none"',
    '    _ -> "some"',
  ].join("\n");

  it("both analyzers translate the let+case body identically", async () => {
    const heur = analyzeScriptHeuristic(LET_CASE, "SveltePurs.Component.Extended");
    if (await treeSitterAvailable()) {
      const ts = await analyzeScript(LET_CASE, "SveltePurs.Component.Extended");
      expect(ts.reactiveDecls).toEqual(heur.reactiveDecls);
    }
    const label = heur.reactiveDecls.find((d) => d.name === "label")!;
    expect(label.tailExpr).toBe(
      'let doubled = n * 2 in case doubled of\n    0 -> "none"\n    _ -> "some"',
    );
    // The verbatim binding still ships in the module for purs to type-check.
    expect(heur.moduleSource).toContain("pure case doubled of");
  });

  it("demotes monadic-style tails with the targeted diagnostic on both paths", async () => {
    const fragment = [
      "discounted :: ReactiveVar Int",
      "discounted = reactive (pure 5)",
      "shipping = reactive do",
      "  s <- read discounted",
      "  case s of",
      "    0 -> pure 0",
      "    _ -> pure 15",
    ].join("\n");
    const heur = analyzeScriptHeuristic(fragment, "SveltePurs.Component.Monadic");
    expect(heur.warnings?.join(" ")).toContain("monadic-style control flow");
    expect(heur.plainNames).toContain("shipping");
    if (await treeSitterAvailable()) {
      const ts = await analyzeScript(fragment, "SveltePurs.Component.Monadic");
      expect(ts.warnings).toEqual(heur.warnings);
      expect(ts.reactiveDecls).toEqual(heur.reactiveDecls);
    }
  });
});

describe("analyzeScriptHeuristic (fallback)", () => {
  it("matches the tree-sitter analysis on the canonical counter example", async () => {
    const hasTs = await treeSitterAvailable();
    const heur = analyzeScriptHeuristic(COUNTER, "SveltePurs.Component.Counter");
    if (hasTs) {
      const ts = await analyzeScript(COUNTER, "SveltePurs.Component.Counter");
      // Both analyzers must agree on the program, up to blank-line cosmetic
      // differences in how decl separators survive the join.
      const normalize = (s: string): string => s.replace(/\n{2,}/g, "\n").trim();
      expect(normalize(ts.moduleSource)).toBe(normalize(heur.moduleSource));
      expect(ts.reactiveDecls).toEqual(heur.reactiveDecls);
      expect(ts.plainNames).toEqual(heur.plainNames);
      expect(ts.functions).toEqual(heur.functions);
    }
    expect(heur.reactiveDecls.map((d) => d.name)).toEqual(["count", "doubled"]);
    expect(heur.plainNames).toEqual(["add"]);
  });

  it("classifies plain functions and values for uncurrying", () => {
    const analyzed = analyzeScriptHeuristic(
      ["mk :: Int -> Int -> Int", "mk x y = x + y", "base :: Int", "base = 3", ""].join("\n"),
      "SveltePurs.Component.Fns",
    );
    expect(analyzed.plainNames).toEqual(["mk", "base"]);
    expect(analyzed.functions).toEqual(["mk"]);
  });
});