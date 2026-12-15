import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit 6", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test 6")).toBe("test-6")
  })
})
