export default function handleQuoteCheck(cents: number) {
  return { valid: assertMinQuote(cents) }
}
