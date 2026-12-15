import { describe, it, expect } from "vitest"
import { slugifyTitle } from "@lab/domain"

describe("extra unit 9", () => {
  it("slugifies", () => {
    expect(slugifyTitle("Test 9")).toBe("test-9")
  })
})
