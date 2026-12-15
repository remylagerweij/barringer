<script setup lang="ts">
const props = defineProps<{ label: string }>()
</script>
<template>
  <div class="promo-widget-12">{{ props.label }}</div>
</template>
