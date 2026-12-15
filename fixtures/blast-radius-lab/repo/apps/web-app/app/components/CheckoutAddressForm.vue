<script setup lang="ts">
import { ref } from "vue"
import { isValidDutchAddress } from "~/utils/validators"
const zip = ref("")
const valid = () => isValidDutchAddress(zip.value)
</script>
<template>
  <form class="address-form">
    <input v-model="zip" />
    <UiBadge v-if="valid()" text="OK" />
  </form>
</template>
