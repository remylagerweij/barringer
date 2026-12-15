import { describe, it, expect, vi } from "vitest"
import * as domain from "@lab/domain"
import { usePricing } from "../../app/composables/usePricing"

describe("usePricing spyOn", () => {
  it("spies on calculateQuote without replacing implementation", () => {
    const spy = vi.spyOn(domain, "calculateQuote")
    expect(usePricing().quoteFor("v1", 10000, 0).totalCents).toBe(12100)
    expect(spy).toHaveBeenCalled()
  })
})
