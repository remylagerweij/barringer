import { describe, it, expect } from "vitest"
import { computeAlphaScore } from "../src/index"

describe("barrel isolation", () => {
  it("uses only computeAlphaScore", () => {
    expect(computeAlphaScore(3)).toBe(30)
  })
})
