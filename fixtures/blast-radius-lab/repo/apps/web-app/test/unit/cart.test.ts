import { describe, it, expect } from "vitest"
import { useCartStore } from "../../app/stores/cart"

describe("cart store", () => {
  it("adds items", () => {
    const cart = useCartStore()
    cart.addItem("v1", 10000)
    expect(cart.totalCents.value).toBe(12100)
  })
})
