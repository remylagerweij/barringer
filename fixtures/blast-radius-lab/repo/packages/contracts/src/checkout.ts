export interface CheckoutOrder {
  orderId: string
  vehicleId: string
  totalCents: number
  status: "pending" | "confirmed"
}

export const CHECKOUT_MIN_CENTS = 100
