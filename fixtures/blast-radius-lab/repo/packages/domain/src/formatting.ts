export function formatEuro(cents: number): string {
  const euros = (cents / 100).toFixed(2)
  return "EUR " + euros
}

export function formatYearBadge(year: number): string {
  return "MY" + String(year)
}

export function slugifyTitle(title: string): string {
  return title.toLowerCase().trim().replace(/[^a-z0-9]+/g, "-")
}
