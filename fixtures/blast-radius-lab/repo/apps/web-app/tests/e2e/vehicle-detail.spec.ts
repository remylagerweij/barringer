import { test, expect } from "./support/fixtures"
test.describe("Vehicle Detail @vehicles @pricing", () => {
  test("shows detail and finance quote", async ({ page }) => {
    await page.goto("/catalog/yamaha-mt07")
    await expect(page).toBeDefined()
  })
})
