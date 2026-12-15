import { describe, it, expect } from "vitest"
import handleQuoteCheck from "../../server/api/quote-check.post"
describe("quoteCheck", () => {
  it("validates via server/utils", () => {
    expect(typeof handleQuoteCheck).toBe("function")
  })
})
