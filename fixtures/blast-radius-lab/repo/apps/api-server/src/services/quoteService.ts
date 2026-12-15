import { calculateQuote } from "@lab/domain"
import { normalizeCountryCode } from "@lab/contracts"

export function buildQuoteForCountry(vehicleId: string, priceCents: number, rawCountry: string) {
  return calculateQuote({
    vehicleId,
    basePriceCents: priceCents,
    discountCents: 0,
    countryCode: normalizeCountryCode(rawCountry),
  })
}
