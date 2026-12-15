import { formatEuro } from "@lab/domain"
export function useAdminMetrics() {
  const formatRevenue = (cents: number) => formatEuro(cents)
  return { formatRevenue }
}
