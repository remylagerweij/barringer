export interface QuoteRequest {
  vehicleId: string
  basePriceCents: number
  discountCents: number
  countryCode: "NL" | "BE" | "DE"
}

export interface QuoteBreakdown {
  subtotalCents: number
  vatCents: number
  totalCents: number
  currency: "EUR"
}

export const VAT_RATES: Record<QuoteRequest["countryCode"], number> = {
  NL: 0.21,
  BE: 0.21,
  DE: 0.19,
}

export function normalizeCountryCode(raw: string): QuoteRequest["countryCode"] {
  const upper = raw.toUpperCase()
  if (upper === "BE" || upper === "DE") return upper
  return "NL"
}
