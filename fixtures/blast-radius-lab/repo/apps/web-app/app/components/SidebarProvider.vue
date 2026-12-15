<script setup lang="ts">
import { provide } from "vue"
provide("sidebarState", "expanded")
</script>
<template><aside><slot /></aside></template>
