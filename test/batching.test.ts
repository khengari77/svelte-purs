import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  __resetSpagoInvocationCount,
  __spagoInvocationCount,
  compilePurescriptModule,
  PurescriptCompileError,
} from "../src/compiler.js";

const CACHE_DIR = path.join(process.cwd(), "node_modules", ".cache", "svelte-purs-batching-test");
const WORKSPACE_SRC = path.join(CACHE_DIR, "workspace", "src");

/**
 * A module source in the SAME layout the preprocessor synthesizes: five fixed
 * header lines, then the author's fragment verbatim. Error-remap positions
 * are defined against this layout.
 */
function componentSource(name: string, body: string[], nonce?: number): string {
  return [
    `module SveltePurs.Component.${name} where${nonce === undefined ? "" : ` -- run ${nonce}`}`,
    "",
    "import Prelude",
    "import Svelte.Reactive (SvelteM, ReactiveVar, read, reactive)",
    "",
    ...body,
  ].join("\n");
}

describe("batched spago builds (issue #3)", () => {
  it(
    "compiles several concurrent components with a single spago invocation",
    async () => {
      // Unique sources per run => guaranteed cache miss => spago actually runs.
      const run = Date.now();
      __resetSpagoInvocationCount();
      const requests = ["BatchA", "BatchB", "BatchC"].map((name) => ({
        moduleName: `SveltePurs.Component.${name}`,
        moduleSource: componentSource(name, ["value :: Int", "value = 1"], run),
        exportNames: ["value"],
        sourceFile: `${name}.svelte`,
        sourceContentStartLine: 1,
      }));

      const results = await Promise.all(
        requests.map((req) => compilePurescriptModule(req, { cacheDir: CACHE_DIR })),
      );

      expect(results).toHaveLength(3);
      for (const r of results) expect(fs.existsSync(r.bundlePath)).toBe(true);
      // All three were coalesced into ONE spago build.
      expect(__spagoInvocationCount()).toBe(1);

      const mod = (await import(results[0].bundlePath)) as Record<string, unknown>;
      expect(mod.value).toBe(1);
    },
    240000,
  );

  it(
    "settles every caller when the same request is enqueued twice and the build fails",
    async () => {
      const run = Date.now();
      const broken = {
        moduleName: "SveltePurs.Component.DupFail",
        moduleSource: componentSource("DupFail", ["bad :: Int", 'bad = "oops"'], run),
        exportNames: [],
        sourceFile: "DupFail.svelte",
        sourceContentStartLine: 1,
      };

      // Identical content => identical bundle path => the second call is a
      // duplicate of the first job. Both promises must settle.
      const results = await Promise.allSettled([
        compilePurescriptModule(broken, { cacheDir: CACHE_DIR }),
        compilePurescriptModule({ ...broken }, { cacheDir: CACHE_DIR }),
      ]);

      expect(results.map((r) => r.status)).toEqual(["rejected", "rejected"]);
    },
    240000,
  );

  it(
    "falls back to per-component builds when the batch fails, attributing errors precisely",
    async () => {
      const run = Date.now();
      const good = {
        moduleName: "SveltePurs.Component.GoodFallback",
        moduleSource: componentSource("GoodFallback", ["value :: Int", "value = 2"], run),
        exportNames: ["value"],
        sourceFile: "GoodFallback.svelte",
        sourceContentStartLine: 1,
      };
      const broken = {
        moduleName: "SveltePurs.Component.BadFallback",
        moduleSource: componentSource("BadFallback", ["bad :: Int", 'bad = "oops"'], run),
        exportNames: [],
        sourceFile: "BadFallback.svelte",
        sourceContentStartLine: 1,
      };

      const [goodResult, brokenError] = await Promise.allSettled([
        compilePurescriptModule(good, { cacheDir: CACHE_DIR }),
        compilePurescriptModule(broken, { cacheDir: CACHE_DIR }),
      ]);

      // The innocent component compiled and its bundle works...
      expect(goodResult.status).toBe("fulfilled");
      if (goodResult.status === "fulfilled") {
        const mod = (await import(goodResult.value.bundlePath)) as Record<string, unknown>;
        expect(mod.value).toBe(2);
      }
      // ...and the broken one reports its own file/line, not a batch dump.
      // `bad = "oops"` sits on fragment line 2 (synth line 7), so the remap
      // points at BadFallback.svelte line 2.
      expect(brokenError.status).toBe("rejected");
      if (brokenError.status === "rejected") {
        expect(brokenError.reason).toBeInstanceOf(PurescriptCompileError);
        expect(String(brokenError.reason)).toMatch(/BadFallback\.svelte:2:\d+/);
      }
    },
    240000,
  );
});

describe("warm-cache workspace hygiene (issue #2)", () => {
  it(
    "purges stray modules from the workspace even when every bundle is a cache hit",
    async () => {
      const req = {
        moduleName: "SveltePurs.Component.WarmPurge",
        moduleSource: componentSource("WarmPurge", ["value :: Int", "value = 3"]),
        exportNames: ["value"],
        sourceFile: "WarmPurge.svelte",
        sourceContentStartLine: 1,
      };
      const opts = { cacheDir: CACHE_DIR };

      // Cold call populates the bundle cache.
      await compilePurescriptModule(req, opts);

      // Simulate a stale/broken leftover sitting in the workspace.
      const bogus = path.join(WORKSPACE_SRC, "Bogus.purs");
      fs.mkdirSync(WORKSPACE_SRC, { recursive: true });
      fs.writeFileSync(bogus, "module Bogus where\nbroken =\n");

      // Warm rebuild: this call must be a genuine cache hit (no spago run),
      // yet the workspace must still be cleaned -- that is issue #2.
      __resetSpagoInvocationCount();
      await compilePurescriptModule(req, opts);
      expect(__spagoInvocationCount()).toBe(0);

      expect(fs.existsSync(bogus)).toBe(false);
    },
    240000,
  );
});
