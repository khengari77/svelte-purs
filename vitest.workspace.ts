import { defineWorkspace } from "vitest/config";
import { envInt } from "./test/support/env.js";

const setupFiles = ["./test/setup/fast-check.ts"];

// Existing test files keep their paths. `unit` is the catch-all: any test
// file not claimed by another project runs there, so a new file can never
// silently run nowhere. Anything that runs spago, purs, npm or the
// scaffolder must be listed under `integration`.
const property = ["test/properties.test.ts", "test/property/**/*.test.ts"];
const integration = [
  "test/integration.test.ts",
  "test/errors.test.ts",
  "test/libmodule.test.ts",
  "test/toolchain.test.ts",
  "test/scaffold.test.ts",
  "test/properties.oracle.test.ts",
];

// Property timeouts scale with FC_NUM_RUNS (default 100).
const runScale = Math.max(1, (envInt("FC_NUM_RUNS") ?? 100) / 100);

export default defineWorkspace([
  {
    test: {
      name: "unit",
      include: ["test/**/*.test.ts"],
      exclude: ["**/node_modules/**", ...property, ...integration],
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
      include: integration,
      setupFiles,
      testTimeout: 300_000 * runScale,
      hookTimeout: 300_000,
      // spago builds are CPU-heavy; running these files in parallel caused
      // timeouts from contention. One fork, files in sequence.
      pool: "forks",
      poolOptions: { forks: { singleFork: true } },
    },
  },
]);
