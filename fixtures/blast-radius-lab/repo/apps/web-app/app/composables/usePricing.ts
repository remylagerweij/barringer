import { calculateQuote, calculateMonthlyLease } from "@lab/domain"
import type { QuoteBreakdown } from "@lab/contracts"

export function usePricing() {
  function quoteFor(vehicleId: string, basePriceCents: number, discountCents = 0): QuoteBreakdown {
    return calculateQuote({ vehicleId, basePriceCents, discountCents, countryCode: "NL" })
  }
  function leaseFor(totalCents: number, months = 48): number {
    return calculateMonthlyLease(totalCents, months)
  }
  return { quoteFor, leaseFor }
}
