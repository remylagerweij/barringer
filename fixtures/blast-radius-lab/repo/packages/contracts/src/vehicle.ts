export interface VehicleDTO {
  id: string
  slug: string
  brand: string
  model: string
  basePriceCents: number
  year: number
}

export interface VehicleFilter {
  brand?: string
  maxPriceCents?: number
  minYear?: number
}

export const DEFAULT_VEHICLE_LIMIT = 24
