<script setup lang="ts">
import PriceLineItem from "./PriceLineItem.vue"
import { useCartStore } from "~/stores/cart"

const cart = useCartStore()
</script>
<template>
  <UiCard title="Summary">
    <PriceLineItem label="Total" :cents="cart.totalCents.value" />
  </UiCard>
</template>
<style scoped>
.summary-box { padding: 12px; }
</style>
