<script setup lang="ts">
import CatalogGrid from "~/components/CatalogGrid.vue"
import { useVehicleSearch } from "~/composables/useVehicleSearch"
const { fetchVehicles } = useVehicleSearch()
const items = await fetchVehicles()
</script>
<template>
  <div class="catalog-page">
    <UiFilterBar query="" />
    <CatalogGrid :items="items" />
  </div>
</template>
