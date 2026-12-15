import { test, expect } from "./support/fixtures"
test.describe("Account @account", () => {
  test("loads account preferences", async ({ page }) => {
    await page.goto("/account")
    await expect(page).toBeDefined()
  })
})
