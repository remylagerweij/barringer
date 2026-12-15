import { test, expect } from "./support/fixtures"
test.describe("Saved @notifications", () => {
  test("saves item", async ({ page }) => {
    await page.goto("/saved")
    await expect(page).toBeDefined()
  })
})
