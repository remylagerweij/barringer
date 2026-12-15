import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit 8", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test 8")).toBe("test-8")
  })
})
