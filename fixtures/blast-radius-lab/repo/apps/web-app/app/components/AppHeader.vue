<script setup lang="ts">
import { useAuth } from "~/composables/useAuth"
const auth = useAuth()
</script>
<template>
  <header class="app-header">
    <span>Motolab</span>
    <UiBadge v-if="auth.isAuthenticated()" text="Member" />
  </header>
</template>
