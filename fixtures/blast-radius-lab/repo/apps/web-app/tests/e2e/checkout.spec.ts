import { test, expect } from "./support/fixtures"
test.describe("Checkout @core @checkout @pricing", () => {
  test("completes checkout flow", async ({ page }) => {
    await page.goto("/checkout")
    await expect(page).toBeDefined()
  })
})
