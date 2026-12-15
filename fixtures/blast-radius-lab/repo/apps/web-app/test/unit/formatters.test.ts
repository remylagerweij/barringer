import { describe, it, expect } from "vitest"
import { formatListingMeta } from "../../app/utils/formatters"

describe("formatters", () => {
  it("formats meta", () => {
    expect(formatListingMeta(1000, 2025)).toContain("MY2025")
  })
})
