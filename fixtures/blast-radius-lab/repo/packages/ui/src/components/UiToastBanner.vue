<script setup lang="ts">
import { useToastStore } from "../stores/toast"
const toast = useToastStore()
</script>
<template>
  <aside class="ui-toast">{{ toast.messages.value.join(", ") }}</aside>
</template>
