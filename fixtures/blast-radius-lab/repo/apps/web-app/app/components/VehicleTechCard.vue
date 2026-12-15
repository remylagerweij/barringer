<script setup lang="ts">
import VehicleSpecLeaf from "./VehicleSpecLeaf.vue"
const props = defineProps<{ year: number; cc: number }>()
</script>
<template>
  <div class="tech-card">
    <VehicleSpecLeaf :year="props.year" />
    <span>{{ props.cc }}cc</span>
  </div>
</template>
