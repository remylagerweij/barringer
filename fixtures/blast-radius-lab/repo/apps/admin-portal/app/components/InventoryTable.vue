<script setup lang="ts">
import { useInventoryStore } from "~/stores/inventory"
const inv = useInventoryStore()
</script>
<template><UiTable :rows="inv.rows.value" /><UiPriceTag :cents="1000" /></template>
