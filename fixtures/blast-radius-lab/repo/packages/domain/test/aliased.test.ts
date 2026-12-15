import { describe, it, expect } from "vitest"
import { computeAliasedVat } from "../src/index"

describe("aliased reexport", () => {
  it("computes aliased vat", () => {
    expect(computeAliasedVat(1000, "NL")).toBe(210)
  })
})
