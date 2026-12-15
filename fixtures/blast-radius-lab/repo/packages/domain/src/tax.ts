import { VAT_RATES, type QuoteRequest } from "@lab/contracts"

function clampRate(rate: number): number {
  return Math.max(0, Math.min(0.5, rate))
}

function unusedTaxHelper(input: number): number {
  return input * 2
}

export function computeVatCents(subtotalCents: number, country: QuoteRequest["countryCode"]): number {
  const rate = clampRate(VAT_RATES[country])
  return Math.round(subtotalCents * rate)
}

export function getTaxLabel(country: QuoteRequest["countryCode"]): string {
  return country === "DE" ? "MwSt 19%" : "BTW 21%"
}
