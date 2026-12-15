import { describe, it, expect } from "vitest"
import { computeVatCents, getTaxLabel } from "../src/tax"

describe("domain tax", () => {
  it("computes NL vat", () => {
    expect(computeVatCents(10000, "NL")).toBe(2100)
  })
  it("returns tax label", () => {
    expect(getTaxLabel("DE")).toBe("MwSt 19%")
  })
})
