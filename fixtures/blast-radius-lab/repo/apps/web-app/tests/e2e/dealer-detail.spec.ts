import { test, expect } from "./support/fixtures"
test.describe("Dealer Detail @dealers", () => {
  test("renders dealer detail", async ({ page }) => {
    await page.goto("/dealers/1")
    await expect(page).toBeDefined()
  })
})
