import { defineConfig } from "vitest/config"

export default defineConfig({
  test: {
    coverage: {
      provider: "v8",
      include: ["src/**"],
      reporter: ["text-summary"],
      // Floors just under the measured coverage; raise them as tests are added, never lower them.
      thresholds: { lines: 72, statements: 72, branches: 74, functions: 90 },
    },
  },
})
