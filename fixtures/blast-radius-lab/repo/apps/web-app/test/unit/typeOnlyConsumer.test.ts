import { describe, it, expect } from "vitest"
import type { QuoteBreakdown, VehicleDTO } from "@lab/contracts"

describe("type-only consumer", () => {
  it("holds static object matching contract shape", () => {
    const q: QuoteBreakdown = { subtotalCents: 1, vatCents: 0, totalCents: 1, currency: "EUR" }
    const v: VehicleDTO = { id: "1", slug: "s", brand: "Yamaha", model: "MT-07", basePriceCents: 100, year: 2025 }
    expect(q.totalCents + v.basePriceCents).toBe(101)
  })
})
