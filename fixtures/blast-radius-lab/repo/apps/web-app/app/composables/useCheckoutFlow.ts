import { useCheckoutStore } from "../stores/checkout"
import { useToastStore } from "@lab/ui/stores/toast"

export function useCheckoutFlow() {
  const store = useCheckoutStore()
  const toast = useToastStore()
  async function submitOrder(vehicleId: string) {
    if (!store.isCheckoutReady()) return null
    const res = await $fetch("/api/checkout", { method: "POST", body: { vehicleId } })
    toast.push("Order confirmed")
    return res
  }
  return { submitOrder }
}
