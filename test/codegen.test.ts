import { describe, expect, it } from "vitest";
import { generateScript } from "../src/codegen.js";
import type { AnalyzedScript } from "../src/types.js";

function analyzed(overrides: Partial<AnalyzedScript> = {}): AnalyzedScript {
  return {
    moduleSource: "",
    moduleName: "M",
    plainNames: [],
    functions: [],
    reactiveDecls: [],
    ...overrides,
  };
}

describe("generateScript", () => {
  it("wires plain values, functions, initializers and derived vars", () => {
    const code = generateScript(
      analyzed({
        plainNames: ["add", "greeting"],
        functions: ["add"],
        reactiveDecls: [
          { name: "count", helperName: "svelteReactive_count", reads: [], tailExpr: "0" },
          {
            name: "doubled",
            helperName: "svelteReactive_doubled",
            reads: [{ boundVar: "c", sourceVar: "count" }],
            tailExpr: "(c * 2)",
          },
        ],
      }),
      "/cache/abc.js",
      "/src/Comp.svelte",
    );

    expect(code).toContain(`import * as __purs from "../cache/abc.js";`);
    expect(code).toContain(`const add = __uncurry(__purs.add);`);
    expect(code).toContain(`const greeting = __purs.greeting;`);
    expect(code).toContain(`let count = __purs.svelteReactive_count;`);
    expect(code).toContain(`$: doubled = __uncurry(__purs.svelteReactive_doubled)(count);`);
  });

  it("wraps multi-read derived vars with the uncurry adapter", () => {
    const code = generateScript(
      analyzed({
        reactiveDecls: [
          {
            name: "sum",
            helperName: "svelteReactive_sum",
            reads: [
              { boundVar: "m", sourceVar: "r1" },
              { boundVar: "n", sourceVar: "r2" },
            ],
            tailExpr: "(m + n)",
          },
        ],
      }),
      "/cache/abc.js",
      "/src/Comp.svelte",
    );
    expect(code).toContain(`$: sum = __uncurry(__purs.svelteReactive_sum)(r1, r2);`);
  });

  it("skips the import and helpers when there is nothing to expose", () => {
    const code = generateScript(analyzed(), "/cache/abc.js", "/src/Comp.svelte");
    expect(code).not.toContain("import");
    expect(code.trim()).toBe("");
  });

  it("builds a relative import path from outside the script directory", () => {
    const code = generateScript(
      analyzed({ plainNames: ["add"], functions: ["add"] }),
      "/home/khengari77/.cache/svelte-purs/bundles/abc.js",
      "/home/khengari77/src/Comp.svelte",
    );
    expect(code).toContain(`from "../.cache/svelte-purs/bundles/abc.js";`);
  });
});