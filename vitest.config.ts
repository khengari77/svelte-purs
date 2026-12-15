import { defineConfig } from "vitest/config";

// Root config: only options that apply across the whole run. The test
// projects (unit, property, integration, …) live in vitest.workspace.ts.
export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      reporter: ["text-summary", "json-summary", "html"],
      // Ratchet: floors at the measured baseline of the full suite. Raise
      // them when coverage goes up; never lower them.
      thresholds: { statements: 91, branches: 78, functions: 98, lines: 91 },
    },
  },
});
