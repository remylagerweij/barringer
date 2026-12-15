import { describe, it, expect } from "vitest"
import { validateEmail } from "../src/validation"

describe("validation", () => {
  it("checks email", () => {
    expect(validateEmail("a@b.nl").valid).toBe(true)
  })
})
