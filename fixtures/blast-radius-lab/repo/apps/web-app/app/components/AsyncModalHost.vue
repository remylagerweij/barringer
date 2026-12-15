<script setup lang="ts">
import { defineAsyncComponent } from "vue"
const AsyncModalBody = defineAsyncComponent(() => import("./AsyncModalBody.vue"))
</script>
<template><AsyncModalBody message="ready" /></template>
