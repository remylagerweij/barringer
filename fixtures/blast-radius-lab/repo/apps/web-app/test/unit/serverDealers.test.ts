import { describe, it, expect } from "vitest"
import handleGetDealers from "../../server/api/dealers.get"

describe("server dealers", () => {
  it("returns limit", () => {
    expect(handleGetDealers().limit).toBe(20)
  })
})
