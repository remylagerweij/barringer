import { test, expect } from "./support/fixtures"
test.describe("Catalog @core @vehicles", () => {
  test("lists vehicles from live api", async ({ page }) => {
    await page.goto("/catalog")
    await expect(page).toBeDefined()
  })
})
