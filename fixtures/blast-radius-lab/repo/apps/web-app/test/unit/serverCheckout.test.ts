import { describe, it, expect } from "vitest"
import handleCheckout from "../../server/api/checkout.post"

describe("server checkout", () => {
  it("computes quote", () => {
    expect(handleCheckout("v1", 10000).ok).toBe(true)
  })
})
