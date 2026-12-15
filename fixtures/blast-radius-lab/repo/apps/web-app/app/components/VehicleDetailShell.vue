<script setup lang="ts">
import VehicleTechCard from "./VehicleTechCard.vue"
import VehicleFinanceCard from "./VehicleFinanceCard.vue"
const props = defineProps<{ year: number; cc: number; baseCents: number }>()
</script>
<template>
  <div class="detail-shell">
    <VehicleTechCard :year="props.year" :cc="props.cc" />
    <VehicleFinanceCard :year="props.year" :base-cents="props.baseCents" />
  </div>
</template>
