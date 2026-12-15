<script setup lang="ts">
const props = defineProps<{ text: string }>()
</script>
<template>
  <span class="ui-badge">{{ props.text }}</span>
</template>
<style scoped>
.ui-badge { border-radius: 4px; }
</style>
