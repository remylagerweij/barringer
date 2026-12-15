import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit 1", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test 1")).toBe("test-1")
  })
})
