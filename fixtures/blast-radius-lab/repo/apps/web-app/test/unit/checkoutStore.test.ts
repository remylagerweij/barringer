import { describe, it, expect } from "vitest"
import { useCheckoutStore } from "../../app/stores/checkout"

describe("checkout store", () => {
  it("checks readiness", () => {
    const store = useCheckoutStore()
    expect(store.isCheckoutReady()).toBe(false)
  })
})
