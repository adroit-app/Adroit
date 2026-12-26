import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["packages/*/src/**/*.test.ts", "scripts/*.test.ts"],
    // The packages arrive one by one; an empty run is not a failure.
    passWithNoTests: true,
  },
});
