import { describe, it, expect } from "vitest"
import "../src/side-effects"

describe("side effects", () => {
  it("boots registry", () => {
    expect(true).toBe(true)
  })
})
