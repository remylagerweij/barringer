import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit 3", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test 3")).toBe("test-3")
  })
})
