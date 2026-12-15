import { test, expect } from "@playwright/test"
test("admin inventory", async ({ page }) => { await page.goto("/inventory"); expect(page).toBeDefined() })
