import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit 7", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test 7")).toBe("test-7")
  })
})
