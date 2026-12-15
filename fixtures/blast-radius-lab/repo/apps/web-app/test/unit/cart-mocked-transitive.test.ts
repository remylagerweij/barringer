import { describe, it, expect, vi } from "vitest"
import { useCartStore } from "../../app/stores/cart"

vi.mock("../../app/composables/usePricing", () => ({
  usePricing: () => ({ quoteFor: () => ({ subtotalCents: 10, vatCents: 2, totalCents: 12, currency: "EUR" }) }),
}))

describe("cart with transitive mock on usePricing", () => {
  it("mocks usePricing so domain/pricing & tax changes do not affect it", () => {
    const cart = useCartStore()
    cart.addItem("v1", 10)
    expect(cart.totalCents.value).toBe(12)
  })
})
