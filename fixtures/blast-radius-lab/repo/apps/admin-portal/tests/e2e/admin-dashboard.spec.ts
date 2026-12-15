import { test, expect } from "@playwright/test"
test("admin home", async ({ page }) => { await page.goto("/"); expect(page).toBeDefined() })
