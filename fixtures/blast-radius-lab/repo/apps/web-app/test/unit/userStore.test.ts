import { describe, it, expect } from "vitest"
import { useUserStore } from "../../app/stores/user"

describe("user store", () => {
  it("validates email", () => {
    expect(useUserStore().canUpdateEmail("a@b.nl")).toBe(true)
  })
})
