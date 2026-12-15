import type { QuoteBreakdown, QuoteRequest } from "@lab/contracts"
import { computeVatCents } from "./tax"

function clampNonNegative(n: number): number {
  return n < 0 ? 0 : n
}

function formatInternalAuditNote(total: number): string {
  return "AUDIT:" + String(total)
}

export function calculateQuote(req: QuoteRequest): QuoteBreakdown {
  const subtotalCents = clampNonNegative(req.basePriceCents - req.discountCents)
  const vatCents = computeVatCents(subtotalCents, req.countryCode)
  return {
    subtotalCents,
    vatCents,
    totalCents: subtotalCents + vatCents,
    currency: "EUR",
  }
}

export function calculateMonthlyLease(totalCents: number, months: number): number {
  if (months <= 0) return totalCents
  const note = formatInternalAuditNote(totalCents)
  return note.length > 0 ? Math.round(totalCents / months) : 0
}

export function calculateDiscountRate(baseCents: number, discountCents: number): number {
  if (baseCents <= 0) return 0
  return Math.min(1, clampNonNegative(discountCents) / baseCents)
}
