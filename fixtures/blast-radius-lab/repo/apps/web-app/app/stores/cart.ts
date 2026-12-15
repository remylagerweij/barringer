import { ref, computed } from "vue"
import { usePricing } from "../composables/usePricing"

export function useCartStore() {
  const items = ref<Array<{ vehicleId: string; basePriceCents: number; discountCents: number }>>([])
  const { quoteFor } = usePricing()
  const totalCents = computed(() =>
    items.value.reduce((acc, item) => acc + quoteFor(item.vehicleId, item.basePriceCents, item.discountCents).totalCents, 0),
  )
  function addItem(vehicleId: string, basePriceCents: number, discountCents = 0) {
    items.value.push({ vehicleId, basePriceCents, discountCents })
  }
  return { items, totalCents, addItem }
}
