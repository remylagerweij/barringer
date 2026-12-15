import { ref } from "vue"
import { CHECKOUT_MIN_CENTS } from "@lab/contracts"
import { useCartStore } from "./cart"

export function useCheckoutStore() {
  const cart = useCartStore()
  const submitting = ref(false)
  function isCheckoutReady(): boolean {
    return cart.totalCents.value >= CHECKOUT_MIN_CENTS
  }
  return { cart, submitting, isCheckoutReady }
}
