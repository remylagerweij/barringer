import { describe, it, expect, vi } from "vitest"
import { useCheckoutStore } from "../../app/stores/checkout"
import { calculateQuote } from "@lab/domain"

vi.mock("../../app/stores/cart", () => ({
  useCartStore: () => ({ totalCents: { value: 500 }, addItem: () => {} }),
}))

describe("checkout diamond half mocked", () => {
  it("mocks cart but still imports calculateQuote directly", () => {
    const store = useCheckoutStore()
    expect(store.isCheckoutReady()).toBe(true)
    expect(calculateQuote({ vehicleId: "1", basePriceCents: 1000, discountCents: 0, countryCode: "NL" }).totalCents).toBe(1210)
  })
})
