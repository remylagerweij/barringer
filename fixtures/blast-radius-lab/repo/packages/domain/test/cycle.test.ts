import { describe, it, expect } from "vitest"
import { cycleEntryA } from "../src/cycle-a"

describe("circular modules", () => {
  it("resolves cleanly", () => {
    expect(cycleEntryA(2)).toBeGreaterThan(0)
  })
})
