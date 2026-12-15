<script setup lang="ts">
import { computed } from "vue"
import { formatEuro } from "@lab/domain"

const props = defineProps<{ cents: number; highlight?: boolean }>()
const label = computed(() => formatEuro(props.cents))
</script>

<template>
  <span class="ui-price-tag" :class="{ highlight: props.highlight }">{{ label }}</span>
</template>

<style scoped>
.ui-price-tag {
  font-weight: 700;
  color: var(--brand-ink);
}
</style>
