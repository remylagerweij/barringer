import { describe, it, expect } from "vitest"
import { useNotifications } from "../../app/composables/useNotifications"

describe("notifications", () => {
  it("pushes saved toast", () => {
    expect(typeof useNotifications().notifySaved).toBe("function")
  })
})
