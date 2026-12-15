import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit 2", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test 2")).toBe("test-2")
  })
})
