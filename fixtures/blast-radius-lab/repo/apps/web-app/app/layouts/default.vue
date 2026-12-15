<script setup lang="ts">
import AppHeader from "~/components/AppHeader.vue"
import AppFooter from "~/components/AppFooter.vue"
</script>
<template>
  <div class="layout-default">
    <AppHeader />
    <main><slot /></main>
    <AppFooter />
  </div>
</template>
