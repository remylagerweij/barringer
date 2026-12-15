<script setup lang="ts">
const prefs = await $fetch("/api/user/preferences")
</script>
<template>
  <div class="account-page">{{ prefs }}</div>
</template>
