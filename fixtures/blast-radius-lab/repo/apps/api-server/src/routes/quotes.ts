import { buildQuoteForCountry } from "../services/quoteService"
export function postQuoteRoute(id: string, price: number, country: string) {
  return buildQuoteForCountry(id, price, country)
}
