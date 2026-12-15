import { describe, it, expect } from "vitest"
import { useAuth } from "../../app/composables/useAuth"

describe("auth", () => {
  it("starts unauthenticated", () => {
    expect(useAuth().isAuthenticated()).toBe(false)
  })
})
