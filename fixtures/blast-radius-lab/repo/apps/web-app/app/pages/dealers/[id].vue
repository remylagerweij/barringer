<script setup lang="ts">
import DealerCard from "~/components/DealerCard.vue"
</script>
<template>
  <div class="dealer-detail"><DealerCard :dealer="{ id: '1', name: 'Moto', city: 'Utrecht', verified: true }" /></div>
</template>
