import { DEFAULT_VEHICLE_LIMIT } from "@lab/contracts"
import { filterVehicles } from "@lab/domain"

export default function handleGetVehicles() {
  return filterVehicles([], {}).slice(0, DEFAULT_VEHICLE_LIMIT)
}
