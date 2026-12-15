<script setup lang="ts">
import { useAdminAuthStore } from "~/stores/adminAuth"
const store = useAdminAuthStore()
</script>
<template><header>{{ store.admin.value?.email }}<UiBadge text="Admin" /></header></template>
