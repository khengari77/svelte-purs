import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { analyzeScriptHeuristic } from "../src/rewrite.js";
import { analyzeScriptWithTreeSitter } from "../src/treeSitter.js";
import { generateScript } from "../src/codegen.js";
import type { AnalyzedScript, ReactiveDecl } from "../src/types.js";

const ARITH_OPS = fc.constantFrom("+", "-", "*");
const smallInt = fc.integer({ min: -20, max: 20 });

const leadBlank = fc.constantFrom("", "", "\n");
const sep = fc.constantFrom("\n", "\n\n", "\n\n\n");

const MODULE_NAME = "SveltePurs.Property.M1";

/**
 * Renders a small, well-formed reactive module fragment whose semantics are
 * fully determined by the generated choices: two derived reactive vars
 * (`out1` with one read, `out2` with two), three initializers and a plain
 * curried function. Every bound variable name and operator/constant is
 * parameterized so a property can compute the expected result in JS.
 */
const moduleArb = fc.record({
  a: smallInt,
  b: smallInt,
  c: smallInt,
  init: fc.integer({ min: 0, max: 50 }),
  op1: ARITH_OPS,
  op2: ARITH_OPS,
  d: smallInt,
  e: smallInt,
});

/** Render a PS integer literal; negatives must be parenthesized (`-1` alone
 * parses as subtraction and fails to type-check). */
const lit = (n: number): string => (n < 0 ? `(${n})` : String(n));

function renderModule(m: {
  a: number;
  b: number;
  c: number;
  init: number;
  op1: string;
  op2: string;
  d: number;
  e: number;
}, sep: string = "\n"): string {
  return [
    "add :: Int -> Int -> Int",
    "add x y = x + y",
    "",
    "count :: ReactiveVar Int",
    `count = reactive (pure ${lit(m.init)})`,
    "",
    "r1 :: ReactiveVar Int",
    `r1 = reactive (pure ${lit(m.a)})`,
    "",
    "r2 :: ReactiveVar Int",
    `r2 = reactive (pure ${lit(m.b)})`,
    "",
    "out1 :: ReactiveVar Int",
    "out1 = reactive do",
    "  m <- read r1",
    `  pure (m ${m.op1} ${lit(m.c)})`,
    "",
    "out2 :: ReactiveVar Int",
    "out2 = reactive do",
    "  m <- read r1",
    "  n <- read r2",
    `  pure ((m ${m.op2} ${lit(m.d)}) * (n * ${lit(m.e)}))`,
    "",
  ].join(sep);
}

function expectedOut1(m: { a: number; c: number; op1: string }): number {
  switch (m.op1) {
    case "+":
      return m.a + m.c;
    case "-":
      return m.a - m.c;
    default:
      return m.a * m.c;
  }
}

function expectedOut2(m: { a: number; b: number; d: number; e: number; op2: string }): number {
  const left = m.op2 === "+" ? m.a + m.d : m.op2 === "-" ? m.a - m.d : m.a * m.d;
  return left * (m.b * m.e);
}

/** A distinct, randomly-sized subset of a pool. */
const distinctSubarray: <T>(pool: T[]) => fc.Arbitrary<T[]> = (pool) => fc.subarray(pool);

/**
 * Codegen syntax checks over generated AnalyzedScript-shaped records. The
 * plain and reactive name pools are disjoint so every declared target is
 * assigned exactly once.
 */
const analyzedArb = fc.record({
  plainNames: distinctSubarray(["alpha", "beta", "gamma", "delta", "epsilon", "zeta"]),
  reactiveNames: distinctSubarray(["rva", "rvb", "rvc", "rvd"]),
});

function buildAnalyzed(a: {
  plainNames: string[];
  reactiveNames: string[];
}): AnalyzedScript {
  const reactiveDecls: ReactiveDecl[] = a.reactiveNames.map((name, i) => ({
    name,
    helperName: `svelteReactive_${name}`,
    reads: i === 0 ? [] : [{ boundVar: "m", sourceVar: a.reactiveNames[0] }],
    tailExpr: i === 0 ? "0" : "(m * 2)",
  }));
  return {
    moduleSource: "",
    moduleName: "M",
    reactiveDecls,
    plainNames: a.plainNames,
    functions: a.plainNames.slice(0, Math.max(0, a.plainNames.length - 1)),
  };
}

describe("property: parser agreement (tree-sitter vs heuristic)", () => {
  it("both analyzers agree on every generated restricted-DSL module", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({ m: moduleArb, lead: leadBlank, sep1: sep, sep2: sep }),
        async ({ m, lead, sep1, sep2 }) => {
          const fragment = `${lead}${renderModule(m).split("\n").join(sep1)}${sep2}`;
          const ts = await analyzeScriptWithTreeSitter(fragment, MODULE_NAME);
          fc.pre(ts !== null);
          const heur = analyzeScriptHeuristic(fragment, MODULE_NAME);
          expect(ts!.reactiveDecls).toEqual(heur.reactiveDecls);
          expect(ts!.plainNames).toEqual(heur.plainNames);
          expect(ts!.functions).toEqual(heur.functions);
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("property: structural invariants of analyzeScript", () => {
  it("preserves decl names, reads, tail expressions and helper wiring", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.record({ m: moduleArb, lead: leadBlank, sep1: sep, sep2: sep }),
        async ({ m, lead, sep1, sep2 }) => {
          const fragment = `${lead}${renderModule(m).split("\n").join(sep1)}${sep2}`;
          const analyzed = analyzeScriptHeuristic(fragment, MODULE_NAME);
          const byName = new Map(analyzed.reactiveDecls.map((d) => [d.name, d]));

          expect(byName.get("count")).toMatchObject({ reads: [], tailExpr: lit(m.init) });
          expect(byName.get("out1")).toMatchObject({
            reads: [{ boundVar: "m", sourceVar: "r1" }],
            tailExpr: `(m ${m.op1} ${lit(m.c)})`,
          });
          expect(byName.get("out2")?.reads).toEqual([
            { boundVar: "m", sourceVar: "r1", innerType: "Int" },
            { boundVar: "n", sourceVar: "r2", innerType: "Int" },
          ]);
          expect(byName.get("out2")?.tailExpr).toBe(`((m ${m.op2} ${lit(m.d)}) * (n * ${lit(m.e)}))`);
          expect(analyzed.plainNames).toEqual(["add"]);
          expect(analyzed.functions).toEqual(["add"]);

          // Every reactive decl appears in the module and gets a correctly
          // shaped helper (params == declared reads).
          for (const decl of analyzed.reactiveDecls) {
            expect(analyzed.moduleSource).toContain(decl.name);
            const helperLine =
              decl.reads.length === 0
                ? `${decl.helperName} = ${decl.tailExpr}`
                : `${decl.helperName} ${decl.reads.map((r) => r.boundVar).join(" ")} = ${decl.tailExpr}`;
            expect(analyzed.moduleSource).toContain(helperLine);
          }
        },
      ),
      { numRuns: 100 },
    );
  });
});

describe("property: compile oracle runs the generated counterparts", () => {
  it(
    "compiles generated modules and helpers compute read-substituted results",
    async () => {
      const { compilePurescriptModule } = await import("../src/compiler.js");

      await fc.assert(
        fc.asyncProperty(moduleArb, async (m) => {
          const fragment = renderModule(m);
          const analyzed = analyzeScriptHeuristic(fragment, MODULE_NAME);
          const { bundlePath } = await compilePurescriptModule(
            {
              moduleName: analyzed.moduleName,
              moduleSource: analyzed.moduleSource,
              exportNames: [...analyzed.plainNames, ...analyzed.reactiveDecls.map((d) => d.helperName)],
            },
            { cacheDir: "node_modules/.cache/svelte-purs-property-test" },
          );
          const mod = (await import(bundlePath)) as Record<string, unknown>;
          // `-0` vs `+0` is a JS arithmetic artifact, not a semantic mismatch.
          const norm = (x: number): number => (Object.is(x, -0) ? 0 : x);

          // A zero-argument helper compiles to a plain value (matched by the
          // `let name = helper` initializer), while multi-arg helpers compile
          // to curried functions.
          expect(norm(mod.svelteReactive_count as number)).toBe(norm(m.init));
          expect(norm((mod.svelteReactive_out1 as (v: number) => number)(m.a))).toBe(norm(expectedOut1(m)));
          expect(
            norm((mod.svelteReactive_out2 as (v: number) => (w: number) => number)(m.a)(m.b)),
          ).toBe(norm(expectedOut2(m)));
          expect((mod.add as (x: number) => (y: number) => number)(2)(3)).toBe(5);
        }),
        { numRuns: 6 },
      );
    },
    120000,
  );
});

describe("property: codegen emits valid, non-colliding declarations", () => {
  it("declares every binding exactly once with the right shape", () => {
    fc.assert(
      fc.property(analyzedArb, (a) => {
        const analyzed = buildAnalyzed(a);
        const code = generateScript(analyzed, "/tmp/x/y.js", "/tmp/x/Comp.svelte");
        const declared = code.match(/^(let|const|\$:)\s+([A-Za-z_$][\w$]*)\s*=/gm) ?? [];
        const names = declared.map((line) => line.split(/\s+/)[1]);

        const count = new Map<string, number>();
        for (const n of names) count.set(n, (count.get(n) ?? 0) + 1);
        for (const name of [...analyzed.plainNames, ...analyzed.reactiveDecls.map((d) => d.name)]) {
          expect(count.get(name)).toBe(1);
        }

        for (const name of analyzed.plainNames) {
          const expectPrefix = analyzed.functions.includes(name)
            ? `const ${name} = __uncurry(__purs.`
            : `const ${name} = __purs.`;
          expect(code).toContain(expectPrefix);
        }

        for (const decl of analyzed.reactiveDecls) {
          if (decl.reads.length === 0) {
            expect(code).toContain(`let ${decl.name} = __purs.${decl.helperName};`);
          } else {
            const args = decl.reads.map((r) => r.sourceVar).join(", ");
            expect(code).toContain(`$: ${decl.name} = __uncurry(__purs.${decl.helperName})(${args});`);
          }
        }

        const needsImport = analyzed.plainNames.length > 0 || analyzed.reactiveDecls.length > 0;
        expect(code.includes("import * as __purs")).toBe(needsImport);
        for (const name of names) expect(name).not.toBe("__purs");
      }),
      { numRuns: 100 },
    );
  });
});