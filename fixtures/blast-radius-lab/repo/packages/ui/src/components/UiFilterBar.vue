<script setup lang="ts">
const props = defineProps<{ query: string }>()
const emit = defineEmits<{ update: [value: string] }>()
</script>
<template>
  <div class="ui-filter-bar">
    <input :value="props.query" @input="emit('update', ($event.target as HTMLInputElement).value)" />
  </div>
</template>
