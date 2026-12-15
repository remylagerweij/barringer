import { ref } from "vue"
import { filterVehicles } from "@lab/domain"
import type { VehicleDTO } from "@lab/contracts"
export function useInventoryStore() {
  const rows = ref<VehicleDTO[]>([])
  const search = (brand: string) => filterVehicles(rows.value, { brand })
  return { rows, search }
}
