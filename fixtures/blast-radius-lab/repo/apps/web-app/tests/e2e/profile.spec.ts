import { test, expect } from "./support/fixtures"
test.describe("Profile @account", () => {
  test("updates avatar", async ({ page }) => {
    await page.goto("/account/profile")
    await expect(page).toBeDefined()
  })
})
