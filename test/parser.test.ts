import { describe, expect, it } from "vitest";
import { classifyChunk, parseReactiveDecl, splitTopLevelChunks } from "../src/parser.js";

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

  it("rejects reads of non-identifiers and non-pure tails", () => {
    const bad1 = ["x = reactive do", "  v <- read (getVar y)", "  pure v"].join("\n");
    expect(parseReactiveDecl(bad1, "x")).toBeNull();
    const bad2 = ["x = reactive do", "  v <- read y", "  let z = 1", "  pure z"].join("\n");
    expect(parseReactiveDecl(bad2, "x")).toBeNull();
  });

  it("rejects a mismatched name", () => {
    expect(parseReactiveDecl("count = reactive (pure 0)", "other")).toBeNull();
  });
});