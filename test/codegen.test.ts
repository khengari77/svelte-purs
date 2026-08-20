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

describe("generateScript imports for markup", () => {
  it("binds unqualified imports, uncurrying those assumed to be functions", () => {
    const code = generateScript(
      analyzed({
        imports: {
          named: [{ name: "pricesTotal", module: "Data.Cart" }, { name: "freeShip", module: "Data.Cart" }],
          namespaces: [],
        },
      }),
      "/cache/abc.js",
      "/src/Comp.svelte",
    );
    expect(code).toContain(`const pricesTotal = __uncurry(__purs.svelteImport_pricesTotal);`);
    expect(code).toContain(`function __uncurry(f) {`);
  });

  it("keeps arity-0 imports as plain values", () => {
    const code = generateScript(
      analyzed({
        imports: { named: [{ name: "GOLD_PRICE", module: "Data.Constants" }], namespaces: [] },
      }),
      "/cache/abc.js",
      "/src/Comp.svelte",
      { importArities: { GOLD_PRICE: 0 } },
    );
    expect(code).toContain(`const GOLD_PRICE = __purs.svelteImport_GOLD_PRICE;`);
    expect(code).not.toContain("__uncurry");
  });

  it("emits namespaces as JS namespace objects backed by the lib bundle", () => {
    const code = generateScript(
      analyzed({
        imports: { named: [], namespaces: [{ module: "Data.Money", alias: "Money" }] },
      }),
      "/cache/abc.js",
      "/src/Comp.svelte",
      { namespaceBundles: { Money: "/cache/lib-esm/Data.Money-123.js" } },
    );
    expect(code).toContain(`import * as Money_ns from "../cache/lib-esm/Data.Money-123.js";`);
    expect(code).toContain(
      `const Money = new Proxy(Money_ns, { get: (t, p) => (typeof t[p] === "function" ? __uncurry(t[p]) : t[p]) });`,
    );
  });
});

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