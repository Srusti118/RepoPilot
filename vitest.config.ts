import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      // Listing the sources also reports files that no test imports, at 0 %.
      include: ["src/**/*.ts"],
      reporter: ["text", "html"],
      // A little under the current numbers, so only a big drop fails. Raise them as coverage grows.
      thresholds: {
        statements: 60,
        branches: 45,
        functions: 67,
        lines: 61,
      },
    },
  },
});
