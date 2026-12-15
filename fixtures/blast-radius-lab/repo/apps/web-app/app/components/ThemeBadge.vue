<script setup lang="ts">
import { inject } from "vue"
const themeMode = inject("themeMode")
</script>
<template><span class="theme-badge">{{ themeMode }}</span></template>
