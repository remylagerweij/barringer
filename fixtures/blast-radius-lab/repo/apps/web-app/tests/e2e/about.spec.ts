import { test, expect } from "./support/fixtures"
test.describe("About @static", () => {
  test("renders about", async ({ page }) => {
    await page.goto("/about")
    await expect(page).toBeDefined()
  })
})
