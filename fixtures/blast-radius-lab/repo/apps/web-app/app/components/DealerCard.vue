<script setup lang="ts">
import type { DealerSummary } from "@lab/contracts"
const props = defineProps<{ dealer: DealerSummary }>()
</script>
<template>
  <div class="dealer-card">
    <span>{{ props.dealer.name }}</span>
    <UiBadge v-if="props.dealer.verified" text="Verified" />
  </div>
</template>
