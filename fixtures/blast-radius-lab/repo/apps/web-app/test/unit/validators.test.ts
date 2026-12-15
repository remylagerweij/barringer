import { describe, it, expect } from "vitest"
import { isValidDutchAddress } from "../../app/utils/validators"

describe("validators", () => {
  it("checks zip", () => {
    expect(isValidDutchAddress("1234 AB")).toBe(true)
  })
})
