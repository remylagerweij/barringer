import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit 10", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test 10")).toBe("test-10")
  })
})
