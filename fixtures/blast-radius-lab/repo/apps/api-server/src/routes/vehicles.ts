import { listFormattedVehicles } from "../services/vehicleService"
export function getVehiclesRoute() {
  return listFormattedVehicles([])
}
