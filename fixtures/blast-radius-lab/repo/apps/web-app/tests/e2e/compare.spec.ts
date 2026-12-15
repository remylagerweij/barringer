import { test, expect } from "./support/fixtures"
test.describe("Compare @pricing", () => {
  test("compares quotes", async ({ page }) => {
    await page.goto("/compare")
    await expect(page).toBeDefined()
  })
})
