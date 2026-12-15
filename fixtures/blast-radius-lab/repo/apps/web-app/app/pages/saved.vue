<script setup lang="ts">
import { useNotifications } from "~/composables/useNotifications"
const { notifySaved } = useNotifications()
</script>
<template><button @click="notifySaved">Save</button></template>
