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