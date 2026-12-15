import { ref } from "vue"
import type { VehicleDTO, VehicleFilter } from "@lab/contracts"
import { filterVehicles } from "@lab/domain"

export function useCatalogStore() {
  const vehicles = ref<VehicleDTO[]>([])
  function applyFilter(filter: VehicleFilter) {
    return filterVehicles(vehicles.value, filter)
  }
  return { vehicles, applyFilter }
}
