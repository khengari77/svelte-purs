import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { analyzeScriptHeuristic } from "../src/rewrite.js";
import { analyzeScriptWithTreeSitter } from "../src/treeSitter.js";
import { generateScript } from "../src/codegen.js";
import type { AnalyzedScript, ReactiveDecl } from "../src/types.js";
import {
  MODULE_NAME,
  leadBlank,
  lit,
  moduleArb,
  renderModule,
  sep,
} from "./arbitraries/reactiveModule.js";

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
    );
  });
});

describe("property: structural invariants of analyzeScript", () => {
  it("preserves decl names, reads, tail expressions and helper wiring", () => {
    fc.assert(
      fc.property(
        fc.record({ m: moduleArb, lead: leadBlank, sep1: sep, sep2: sep }),
        ({ m, lead, sep1, sep2 }) => {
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
    );
  });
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
    );
  });
});