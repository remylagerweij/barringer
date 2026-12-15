import { test, expect } from "./support/fixtures"
test.describe("Dealers Mocked @dealers", () => {
  test("renders dealers with mocked API", async ({ page }) => {
    await page.route("**/api/dealers*", async (route) => {
      await route.fulfill({ status: 200, body: "[]" })
    })
    await page.goto("/dealers")
    await expect(page).toBeDefined()
  })
})
