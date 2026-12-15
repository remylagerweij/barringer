import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit 4", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test 4")).toBe("test-4")
  })
})
