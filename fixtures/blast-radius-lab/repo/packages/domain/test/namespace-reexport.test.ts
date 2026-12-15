import { describe, it, expect } from "vitest"
import { taxNs } from "../src/tax-ns"

describe("namespace reexport", () => {
  it("computes vat via ns", () => {
    expect(taxNs.computeVatCents(1000, "NL")).toBe(210)
  })
})
