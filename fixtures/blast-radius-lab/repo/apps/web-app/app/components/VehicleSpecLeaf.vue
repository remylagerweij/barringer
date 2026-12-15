<script setup lang="ts">
import { formatYearBadge } from "@lab/domain"
const props = defineProps<{ year: number }>()
</script>
<template>
  <span class="spec-leaf">{{ formatYearBadge(props.year) }}</span>
</template>
