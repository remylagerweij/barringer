import { describeVehiclePrice, filterVehicles } from "@lab/domain"
import type { VehicleDTO } from "@lab/contracts"

export function listFormattedVehicles(items: VehicleDTO[]) {
  return filterVehicles(items, {}).map(describeVehiclePrice)
}
