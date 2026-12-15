import { describe, it, expect, vi } from "vitest"
import { usePricing } from "../../app/composables/usePricing"

vi.mock("@lab/domain", () => ({
  calculateQuote: () => ({ subtotalCents: 1, vatCents: 0, totalCents: 1, currency: "EUR" }),
  calculateMonthlyLease: () => 1,
}))

describe("usePricing full mock", () => {
  it("uses mocked domain", () => {
    expect(usePricing().quoteFor("v1", 100, 0).totalCents).toBe(1)
  })
})
