<script setup lang="ts">
import DealerCard from "~/components/DealerCard.vue"
const dealers = await $fetch("/api/dealers")
</script>
<template>
  <div class="dealers-page">
    <DealerCard v-for="d in dealers" :key="d.id" :dealer="d" />
  </div>
</template>
