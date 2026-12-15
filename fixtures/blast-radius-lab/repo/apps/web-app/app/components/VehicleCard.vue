<script setup lang="ts">
import type { VehicleDTO } from "@lab/contracts"
import { formatListingMeta } from "~/utils/formatters"
const props = defineProps<{ vehicle: VehicleDTO }>()
</script>
<template>
  <article class="vehicle-card">
    <h4>{{ props.vehicle.brand }} {{ props.vehicle.model }}</h4>
    <p>{{ formatListingMeta(props.vehicle.basePriceCents, props.vehicle.year) }}</p>
    <UiPriceTag :cents="props.vehicle.basePriceCents" />
  </article>
</template>
<style scoped>
.vehicle-card { padding: 16px; border-radius: 8px; }
</style>
