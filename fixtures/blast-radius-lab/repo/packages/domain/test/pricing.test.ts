import { describe, it, expect } from "vitest"
import { calculateQuote, calculateMonthlyLease } from "../src/pricing"

describe("domain pricing", () => {
  it("calculates quote", () => {
    expect(calculateQuote({ vehicleId: "1", basePriceCents: 10000, discountCents: 0, countryCode: "NL" }).totalCents).toBe(12100)
  })
  it("calculates monthly lease", () => {
    expect(calculateMonthlyLease(12000, 12)).toBe(1000)
  })
})
