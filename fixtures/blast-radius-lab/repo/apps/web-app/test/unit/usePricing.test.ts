import { describe, it, expect } from "vitest"
import { usePricing } from "../../app/composables/usePricing"

describe("usePricing", () => {
  it("quotes NL price", () => {
    const { quoteFor } = usePricing()
    expect(quoteFor("v1", 10000, 0).totalCents).toBe(12100)
  })
})
