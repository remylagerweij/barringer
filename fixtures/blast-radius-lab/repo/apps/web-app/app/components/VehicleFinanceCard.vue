<script setup lang="ts">
import VehicleSpecLeaf from "./VehicleSpecLeaf.vue"
const props = defineProps<{ year: number; baseCents: number }>()
// Uses Nuxt auto-imported composable usePricing() without explicit import!
const { quoteFor, leaseFor } = usePricing()
const quote = quoteFor("v-1", props.baseCents, 0)
const monthly = leaseFor(quote.totalCents, 48)
</script>
<template>
  <div class="finance-card">
    <VehicleSpecLeaf :year="props.year" />
    <UiPriceTag :cents="monthly" />
  </div>
</template>
