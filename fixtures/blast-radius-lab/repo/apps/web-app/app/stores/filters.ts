import { ref } from "vue"
import { DEFAULT_VEHICLE_LIMIT } from "@lab/contracts"

export function useFiltersStore() {
  const brand = ref<string | undefined>(undefined)
  const limit = ref(DEFAULT_VEHICLE_LIMIT)
  return { brand, limit }
}
