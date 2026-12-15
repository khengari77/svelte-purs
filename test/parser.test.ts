import { describe, expect, it } from "vitest";
import {
  buildHelperSource,
  classifyChunk,
  extractImports,
  importReExportLine,
  parseReactiveDecl,
  parseReactiveDeclDetailed,
  splitTopLevelChunks,
} from "../src/parser.js";
import type { ReactiveDecl } from "../src/types.js";

describe("splitTopLevelChunks", () => {
  it("splits declarations on the offside rule", () => {
    const chunks = splitTopLevelChunks("a = 1\nb = 2\n");
    expect(chunks).toHaveLength(2);
    expect(chunks[0]).toContain("a = 1");
    expect(chunks[1]).toContain("b = 2");
  });

  it("keeps an indented do-block with its binding", () => {
    const src = [
      "doubled :: ReactiveVar Int",
      "doubled = reactive do",
      "  c <- read count",
      "  pure (c * 2)",
      "plain = 3",
    ].join("\n");
    const chunks = splitTopLevelChunks(src);
    const doChunk = chunks.find((c) => c.includes("reactive do"));
    expect(doChunk).toBeDefined();
    expect(doChunk!.split("\n")).toHaveLength(3);
  });

  it("discards blank-only fragments", () => {
    expect(splitTopLevelChunks("\n\n  \n")).toHaveLength(0);
  });
});

describe("classifyChunk", () => {
  it("classifies a binding with parameters", () => {
    const chunk = classifyChunk("add x y = x + y");
    expect(chunk).toEqual({ kind: "binding", name: "add", text: "add x y = x + y", params: ["x", "y"] });
  });

  it("classifies a value binding", () => {
    const chunk = classifyChunk("count = reactive (pure 0)");
    expect(chunk.kind).toBe("binding");
    if (chunk.kind === "binding") {
      expect(chunk.name).toBe("count");
      expect(chunk.params).toHaveLength(0);
    }
  });

  it("passes through type signatures and reserved keywords", () => {
    expect(classifyChunk("add :: Int -> Int").kind).toBe("other");
    expect(classifyChunk("data Maybe a = Nothing | Just a").kind).toBe("other");
    expect(classifyChunk("import Prelude").kind).toBe("other");
    expect(classifyChunk("foreign import sqrt :: Number -> Number").kind).toBe("other");
  });

  it("passes through binding fragments without a top-level = on the first line", () => {
    expect(classifyChunk("  guarded args").kind).toBe("other");
  });
});

describe("parseReactiveDecl", () => {
  it("parses reactive (pure expr)", () => {
    expect(parseReactiveDecl("count = reactive (pure 0)", "count")).toEqual({
      name: "count",
      reads: [],
      tailExpr: "0",
    });
  });

  it("parses reactive $ pure expr", () => {
    expect(parseReactiveDecl("count = reactive $ pure 1", "count")).toEqual({
      name: "count",
      reads: [],
      tailExpr: "1",
    });
  });

  it("parses a reactive do-block", () => {
    const chunk = ["doubled = reactive do", "  c <- read count", "  pure (c * 2)"].join("\n");
    expect(parseReactiveDecl(chunk, "doubled")).toEqual({
      name: "doubled",
      reads: [{ boundVar: "c", sourceVar: "count" }],
      tailExpr: "(c * 2)",
    });
  });

  it("parses a trailing newline as single-line", () => {
    expect(parseReactiveDecl("count = reactive (pure 0)\n", "count")).not.toBeNull();
  });

  it("rejects a non-reactive binding and multi-line pure tails", () => {
    expect(parseReactiveDecl("x = add 1 2", "x")).toBeNull();
    expect(parseReactiveDecl("x = reactive (pure\n  foo)", "x")).toBeNull();
  });

  it("rejects reads of non-identifiers; let steps now translate", () => {
    const bad1 = ["x = reactive do", "  v <- read (getVar y)", "  pure v"].join("\n");
    expect(parseReactiveDecl(bad1, "x")).toBeNull();
    // Since issue #1 support: single-line `let` steps splice onto the tail.
    const withLet = ["x = reactive do", "  v <- read y", "  let z = 1", "  pure z"].join("\n");
    expect(parseReactiveDecl(withLet, "x")).toMatchObject({ tailExpr: "let z = 1 in z" });
  });

  it("rejects a mismatched name", () => {
    expect(parseReactiveDecl("count = reactive (pure 0)", "other")).toBeNull();
  });

  it("splices single-line let steps and strips the pure head of a multi-line case tail", () => {
    const chunk = [
      "label = reactive do",
      "  n <- read count",
      "  let doubled = n * 2",
      "  pure case doubled of",
      '    0 -> "none"',
      '    _ -> "some"',
    ].join("\n");
    expect(parseReactiveDecl(chunk, "label")).toEqual({
      name: "label",
      reads: [{ boundVar: "n", sourceVar: "count" }],
      tailExpr: 'let doubled = n * 2 in case doubled of\n    0 -> "none"\n    _ -> "some"',
    });
  });

  it("classifies monadic-style tails for a targeted diagnostic", () => {
    const chunk = [
      "ship = reactive do",
      "  s <- read discounted",
      "  case s of",
      "    0 -> pure 0",
      "    _ -> pure 15",
    ].join("\n");
    expect(parseReactiveDeclDetailed(chunk, "ship")).toEqual({ kind: "monadic-tail" });
    expect(parseReactiveDecl(chunk, "ship")).toBeNull();
  });

  it("still rejects unsupported intermediate statements as generic oversteps", () => {
    const chunk = ["x = reactive do", "  v <- someAction", "  pure v"].join("\n");
    expect(parseReactiveDeclDetailed(chunk, "x")).toEqual({ kind: "unsupported" });
  });
});

describe("buildHelperSource", () => {
  it("types each helper parameter from its read source's inner type", () => {
    const decl: ReactiveDecl = {
      name: "msg",
      helperName: "svelteReactive_msg",
      reads: [
        { boundVar: "c", sourceVar: "count", innerType: "Int" },
        { boundVar: "n", sourceVar: "name", innerType: "String" },
      ],
      tailExpr: "(show c <> n)",
      declaredType: "ReactiveVar String",
    };
    const out = buildHelperSource(decl);
    expect(out).toContain("svelteReactive_msg :: Int -> String -> String");
    expect(out).toContain("svelteReactive_msg c n = (show c <> n)");
  });

  it("falls back to the declared inner type for reads without a signature", () => {
    const decl: ReactiveDecl = {
      name: "total",
      helperName: "svelteReactive_total",
      reads: [{ boundVar: "v", sourceVar: "ghost" }],
      tailExpr: "(v + 1)",
      declaredType: "ReactiveVar Int",
    };
    expect(buildHelperSource(decl).startsWith("svelteReactive_total :: Int -> Int")).toBe(true);
  });

  it("emits no signature for an unsigned binding even when reads are typed", () => {
    const decl: ReactiveDecl = {
      name: "out",
      helperName: "svelteReactive_out",
      reads: [{ boundVar: "v", sourceVar: "other", innerType: "Int" }],
      tailExpr: "(v)",
    };
    const out = buildHelperSource(decl);
    expect(out.startsWith("svelteReactive_out ::")).toBe(false);
    expect(out).toContain("svelteReactive_out v = (v)");
  });

  it("emits no signature for initializers", () => {
    const decl: ReactiveDecl = {
      name: "count",
      helperName: "svelteReactive_count",
      reads: [],
      tailExpr: "0",
    };
    expect(buildHelperSource(decl)).toBe("svelteReactive_count = 0");
  });
});

describe("extractImports", () => {
  it("records unqualified names and qualified aliases", () => {
    const fragment = [
      "import Data.Cart (pricesTotal, shipping)",
      "import Data.Money as Money",
      "import Data (goldPrice)",
      "x = reactive (pure 1)",
    ].join("\n");
    expect(extractImports(fragment)).toEqual({
      named: [
        { name: "pricesTotal", module: "Data.Cart" },
        { name: "shipping", module: "Data.Cart" },
        { name: "goldPrice", module: "Data" },
      ],
      namespaces: [{ module: "Data.Money", alias: "Money" }],
    });
  });

  it("ignores bare imports and non-import lines", () => {
    const fragment = ["module not at top", "import Data.Map", "import Prelude"].join("\n");
    expect(extractImports(fragment)).toEqual({ named: [], namespaces: [] });
  });

  it("skips multi-line import lists without mishandling the fragment", () => {
    const fragment = ["import Data.Cart", "  (pricesTotal,", "   shipping)", "y = 2"].join("\n");
    // The single-line scanner does not support the wrapped list: no markup
    // names are claimed, but the module is still compiled by spago.
    expect(extractImports(fragment).named).toEqual([]);
  });

  it("treats the hybrid `import M (a) as X` form as qualified-only names", () => {
    const fragment = ["import Data.Money (formatPrice, zero) as Money", "y = 2"].join("\n");
    // PureScript makes the listed names qualified-only (`Money.formatPrice`),
    // so they must NOT be claimed as bare markup names -- that would generate
    // an unqualified re-export binding and fail the PureScript compile.
    expect(extractImports(fragment)).toEqual({
      named: [
        { name: "formatPrice", module: "Data.Money", qualifiedBy: "Money" },
        { name: "zero", module: "Data.Money", qualifiedBy: "Money" },
      ],
      namespaces: [],
    });
    expect(importReExportLine({ name: "formatPrice", module: "Data.Money", qualifiedBy: "Money" })).toBe(
      "svelteImport_Money_formatPrice = Money.formatPrice",
    );
  });
});