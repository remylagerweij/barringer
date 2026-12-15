import { calculateQuote } from "@lab/domain"
import { CHECKOUT_MIN_CENTS } from "@lab/contracts"

export default function handleCheckout(vehicleId: string, basePriceCents: number) {
  const quote = calculateQuote({ vehicleId, basePriceCents, discountCents: 0, countryCode: "NL" })
  return { ok: quote.totalCents >= CHECKOUT_MIN_CENTS, quote }
}
