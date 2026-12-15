<script setup lang="ts">
const props = defineProps<{ title: string }>()
</script>
<template>
  <section class="ui-card">
    <h3>{{ props.title }}</h3>
    <slot />
  </section>
</template>
<style scoped>
.ui-card { border: 1px solid #ddd; }
</style>
