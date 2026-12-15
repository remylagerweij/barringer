<script setup lang="ts">
const props = defineProps<{ label: string; disabled?: boolean }>()
const emit = defineEmits<{ click: [] }>()
</script>

<template>
  <button class="ui-btn" :disabled="props.disabled" @click="emit('click')">
    {{ props.label }}
  </button>
</template>

<style scoped>
.ui-btn {
  padding: 8px 16px;
  background: var(--brand-primary);
}
</style>
