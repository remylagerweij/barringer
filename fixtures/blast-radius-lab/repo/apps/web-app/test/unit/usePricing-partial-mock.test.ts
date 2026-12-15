import { describe, it, expect, vi } from "vitest"
import { usePricing } from "../../app/composables/usePricing"

vi.mock("@lab/domain", async (importOriginal) => {
  const mod = await importOriginal<typeof import("@lab/domain")>()
  return { ...mod }
})

describe("usePricing partial mock", () => {
  it("still executes real domain pricing", () => {
    expect(usePricing().quoteFor("v1", 10000, 0).totalCents).toBe(12100)
  })
})
