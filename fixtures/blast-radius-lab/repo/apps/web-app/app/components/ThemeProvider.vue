<script setup lang="ts">
import { provide } from "vue"
provide("themeMode", "dark")
</script>
<template><div class="theme-provider"><slot /></div></template>
