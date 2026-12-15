import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { analyzeScript } from "../src/rewrite.js";
import { envInt } from "./support/env.js";
import { expectedOut1, expectedOut2, moduleArb, renderModule, MODULE_NAME } from "./arbitraries/reactiveModule.js";

/**
 * The real purs compiler as a semantic oracle: compile generated modules,
 * execute the output and compare with values computed from the generator.
 * Runs in the `integration` project (it needs spago); FC_ORACLE_RUNS scales it.
 * It analyzes with `analyzeScript`, the production path (tree-sitter first,
 * heuristic fallback), so the compiled module is the one users get.
 */
const ORACLE_RUNS = envInt("FC_ORACLE_RUNS", { min: 1 }) ?? 6;
// A cold spago build dominates the first run; later runs are cache-warm.
const ORACLE_TIMEOUT = Math.max(300_000, ORACLE_RUNS * 60_000);

describe("property: compile oracle runs the generated counterparts", () => {
  it(
    "compiles generated modules and helpers compute read-substituted results",
    async () => {
      const { compilePurescriptModule } = await import("../src/compiler.js");

      await fc.assert(
        fc.asyncProperty(moduleArb, async (m) => {
          const fragment = renderModule(m);
          const analyzed = await analyzeScript(fragment, MODULE_NAME);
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
        { numRuns: ORACLE_RUNS },
      );
    },
    ORACLE_TIMEOUT,
  );
});
