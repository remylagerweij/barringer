<script setup lang="ts">
import { useAdminMetrics } from "~/composables/useAdminMetrics"
const { formatRevenue } = useAdminMetrics()
</script>
<template><div>{{ formatRevenue(50000) }}</div></template>
