<script setup lang="ts">
import VehicleCard from "./VehicleCard.vue"
import type { VehicleDTO } from "@lab/contracts"
const props = defineProps<{ items: VehicleDTO[] }>()
</script>
<template>
  <div class="catalog-grid">
    <VehicleCard v-for="v in props.items" :key="v.id" :vehicle="v" />
  </div>
</template>
