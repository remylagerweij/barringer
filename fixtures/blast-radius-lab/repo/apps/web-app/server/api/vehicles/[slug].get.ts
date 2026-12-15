import { slugifyTitle } from "@lab/domain"

export default function handleGetVehicleBySlug(slug: string) {
  return { slug: slugifyTitle(slug), basePriceCents: 899900 }
}
