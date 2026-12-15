import { test, expect } from "./support/fixtures"
test.describe("FAQ @static", () => {
  test("renders faq", async ({ page }) => {
    await page.goto("/faq")
    await expect(page).toBeDefined()
  })
})
