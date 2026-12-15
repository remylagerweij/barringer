import { useCatalogStore } from "../stores/catalog"
import { useFiltersStore } from "../stores/filters"

export function useVehicleSearch() {
  const catalog = useCatalogStore()
  const filters = useFiltersStore()
  async function fetchVehicles() {
    const data = await $fetch("/api/vehicles")
    return catalog.applyFilter({ brand: filters.brand.value }) ?? data
  }
  return { fetchVehicles }
}
