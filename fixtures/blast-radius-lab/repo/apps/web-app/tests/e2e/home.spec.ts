import { test, expect } from "./support/fixtures"
test.describe("Home @core", () => {
  test("loads home page", async ({ page }) => {
    await page.goto("/")
    await expect(page).toBeDefined()
  })
})
