import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit 5", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test 5")).toBe("test-5")
  })
})
