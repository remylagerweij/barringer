<script setup lang="ts">
import VehicleDetailShell from "~/components/VehicleDetailShell.vue"
const data = await $fetch("/api/vehicles/yamaha-mt07")
</script>
<template>
  <div class="detail-page">
    <VehicleDetailShell :year="2025" :cc="689" :base-cents="data ? 899900 : 0" />
  </div>
</template>
