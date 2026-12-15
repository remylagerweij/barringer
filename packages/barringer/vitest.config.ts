import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**"],
      reporter: ["text-summary"],
      // Floors just under the measured coverage; raise them as tests are added, never lower them.
      thresholds: { lines: 71, statements: 69, branches: 58, functions: 77 },
    },
  },
})
