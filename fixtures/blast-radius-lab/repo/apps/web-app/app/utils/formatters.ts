import { formatEuro, formatYearBadge } from "@lab/domain"

export function formatListingMeta(cents: number, year: number): string {
  return formatYearBadge(year) + " | " + formatEuro(cents)
}
