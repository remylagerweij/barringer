import type { VehicleDTO, VehicleFilter } from "@lab/contracts"
import { formatEuro } from "./formatting"

export function filterVehicles(items: VehicleDTO[], filter: VehicleFilter): VehicleDTO[] {
  return items.filter((v) => {
    if (filter.brand && v.brand !== filter.brand) return false
    if (filter.maxPriceCents !== undefined && v.basePriceCents > filter.maxPriceCents) return false
    if (filter.minYear !== undefined && v.year < filter.minYear) return false
    return true
  })
}

export function describeVehiclePrice(vehicle: VehicleDTO): string {
  return vehicle.brand + " " + vehicle.model + " - " + formatEuro(vehicle.basePriceCents)
}
