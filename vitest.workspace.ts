import { defineWorkspace } from "vitest/config";
import { envInt } from "./test/support/env.js";

const setupFiles = ["./test/setup/fast-check.ts"];

// The fast projects are opt-in; `integration` is the catch-all. A test file
// nobody classified therefore runs in the slow, serial, spago-capable lane,
// never in `fast` (which has no spago cache, a 10 s timeout and runs files
// in parallel). Only list a file under `unit` or `property` if it never
// spawns spago, purs, npm or the scaffolder. The three projects are disjoint
// by construction, so no file runs twice.
const unit = [
  "test/parser.test.ts",
  "test/rewrite.test.ts",
  "test/codegen.test.ts",
  "test/blocks.test.ts",
  "test/unit/**/*.test.ts",
];
const property = ["test/properties.test.ts", "test/property/**/*.test.ts"];

// The `property` timeout scales with FC_NUM_RUNS (default 100). Integration
// has a fixed 300 s; the compile oracle sizes its own from FC_ORACLE_RUNS.
const runScale = Math.max(1, (envInt("FC_NUM_RUNS", { min: 1 }) ?? 100) / 100);

export default defineWorkspace([
  {
    test: {
      name: "unit",
      include: unit,
      setupFiles,
      testTimeout: 10_000,
    },
  },
  {
    test: {
      name: "property",
      include: property,
      setupFiles,
      testTimeout: 60_000 * runScale,
    },
  },
  {
    test: {
      name: "integration",
      include: ["test/**/*.test.ts"],
      exclude: ["**/node_modules/**", ...unit, ...property],
      setupFiles,
      testTimeout: 300_000,
      hookTimeout: 300_000,
      // spago builds are CPU-heavy; running these files in parallel caused
      // timeouts from contention. One fork, files in sequence.
      pool: "forks",
      poolOptions: { forks: { singleFork: true } },
    },
  },
]);
