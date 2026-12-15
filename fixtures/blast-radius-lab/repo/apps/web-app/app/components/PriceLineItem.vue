<script setup lang="ts">
import { formatEuro } from "@lab/domain"
const props = defineProps<{ label: string; cents: number }>()
</script>
<template>
  <div class="price-line">
    <span>{{ props.label }}</span>
    <UiPriceTag :cents="props.cents" />
    <small>{{ formatEuro(props.cents) }}</small>
  </div>
</template>
<style scoped>
.price-line {
  display: flex;
  justify-content: space-between;
}
</style>
