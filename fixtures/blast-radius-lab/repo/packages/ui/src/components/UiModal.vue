<script setup lang="ts">
const props = defineProps<{ open: boolean; title: string }>()
const emit = defineEmits<{ close: [] }>()
</script>
<template>
  <div v-if="props.open" class="ui-modal">
    <header>{{ props.title }}</header>
    <slot />
    <button @click="emit('close')">Close</button>
  </div>
</template>
