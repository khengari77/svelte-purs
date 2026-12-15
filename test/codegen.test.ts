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
    expect(code).toContain(`function __uncurry(f, arity) {`);
  });

  it("keeps arity-0 imports as plain values", () => {
    const code = generateScript(
      analyzed({
        imports: { named: [{ name: "GOLD_PRICE", module: "Data.Constants" }], namespaces: [] },
      }),
      "/cache/abc.js",
      "/src/Comp.svelte",
      { importArities: { svelteImport_GOLD_PRICE: 0 } },
    );
    expect(code).toContain(`const GOLD_PRICE = __purs.svelteImport_GOLD_PRICE;`);
    expect(code).not.toContain("__uncurry");
  });

  it("emits namespaces as eagerly-copied plain objects (never a Proxy)", () => {
    const code = generateScript(
      analyzed({
        imports: { named: [], namespaces: [{ module: "Data.Money", alias: "Money" }] },
      }),
      "/cache/abc.js",
      "/src/Comp.svelte",
      { namespaceBundles: { Money: "/cache/lib-esm/Data.Money-123.js" } },
    );
    expect(code).toContain(`import * as Money_ns from "../cache/lib-esm/Data.Money-123.js";`);
    // Bundlers freeze module namespaces, so values must be copied into a
    // plain object -- a Proxy returning wrapped functions would violate the
    // proxy invariant on every function property (the Bug 2 crash).
    expect(code).toContain(`const Money = {};`);
    expect(code).toContain(`for (const k of Object.keys(Money_ns)) {`);
    expect(code).toContain(`Money[k] = Money_arity[k] === 0 ? v : __uncurry(v, Money_arity[k]);`);
    expect(code).not.toContain("Proxy");
  });

  it("assembles hybrid `(names) as Alias` imports from per-name re-exports", () => {
    const code = generateScript(
      analyzed({
        imports: {
          named: [
            { name: "formatPrice", module: "Data.Money", qualifiedBy: "Money" },
            { name: "zero", module: "Data.Money", qualifiedBy: "Money" },
          ],
          namespaces: [],
        },
      }),
      "/cache/abc.js",
      "/src/Comp.svelte",
      { importArities: { svelteImport_Money_zero: 0 } },
    );
    expect(code).toContain(`const Money = { formatPrice: __uncurry(__purs.svelteImport_Money_formatPrice), zero: __purs.svelteImport_Money_zero };`);
  });

  it("the emitted namespace copy works against a bundler-frozen module namespace", () => {
    // Reproduces the Bug 2 environment exactly: rollup/Vite emit ESM
    // namespaces as frozen, non-configurable objects. A Proxy returning
    // wrapped functions throws `TypeError: 'get' on proxy ... did not
    // return its actual value`; copying values into a plain object cannot.
    const uncurry = (f: unknown) =>
      function (...args: unknown[]) {
        let r: unknown = f;
        for (const a of args) r = (r as (a: unknown) => unknown)(a);
        return r;
      };
    const curriedDouble = (x: number) => (y: number) => x * y;
    const Money_ns = Object.freeze(
      Object.defineProperty({ __proto__: null, double: curriedDouble }, Symbol.toStringTag, {
        value: "Module",
      }),
    ) as Record<string | symbol, unknown>;

    const Money: Record<string, unknown> = {};
    for (const k of Object.keys(Money_ns)) {
      Money[k] = typeof Money_ns[k] === "function" ? uncurry(Money_ns[k]) : Money_ns[k];
    }

    expect((Money.double as (a: number, b: number) => number)(6, 7)).toBe(42);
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

  it("defines __uncurry even when the only binding is a single-read derived var", () => {
    // Regression: `$:` always routes through __uncurry, so a component whose
    // sole export is a one-read derived var still needs the adapter emitted.
    const code = generateScript(
      analyzed({
        reactiveDecls: [
          {
            name: "label",
            helperName: "svelteReactive_label",
            reads: [{ boundVar: "n", sourceVar: "count" }],
            tailExpr: "(show n)",
          },
        ],
      }),
      "/cache/abc.js",
      "/src/Comp.svelte",
    );
    expect(code).toContain(`$: label = __uncurry(__purs.svelteReactive_label)(count);`);
    expect(code).toContain("function __uncurry(f, arity) {");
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