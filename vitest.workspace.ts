import { defineWorkspace } from "vitest/config";

const setupFiles = ["./test/setup/fast-check.ts"];

// Existing test files keep their paths; projects classify them by explicit
// globs. A new pure test goes into `unit`; anything that runs spago, purs,
// npm or the scaffolder goes into `integration`.
export default defineWorkspace([
  {
    test: {
      name: "unit",
      include: [
        "test/parser.test.ts",
        "test/rewrite.test.ts",
        "test/codegen.test.ts",
        "test/blocks.test.ts",
        "test/unit/**/*.test.ts",
      ],
      setupFiles,
      testTimeout: 10_000,
    },
  },
  {
    test: {
      name: "property",
      include: ["test/properties.test.ts", "test/property/**/*.test.ts"],
      setupFiles,
      testTimeout: 60_000,
    },
  },
  {
    test: {
      name: "integration",
      include: [
        "test/integration.test.ts",
        "test/errors.test.ts",
        "test/libmodule.test.ts",
        "test/batching.test.ts",
        "test/toolchain.test.ts",
        "test/scaffold.test.ts",
        "test/properties.oracle.test.ts",
      ],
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
