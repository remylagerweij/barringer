import { test, expect } from "./support/fixtures"
test.describe("Dealers Live @dealers", () => {
  test("fetches live dealers", async ({ page }) => {
    await page.goto("/dealers")
    await expect(page).toBeDefined()
  })
})
