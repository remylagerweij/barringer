<script setup lang="ts">
import { usePricing } from "~/composables/usePricing"
const { quoteFor } = usePricing()
const q = quoteFor("cmp", 100000, 5000)
</script>
<template>
  <div class="compare-page"><UiPriceTag :cents="q.totalCents" /></div>
</template>
