<script setup lang="ts">
import PriceSummary from "./PriceSummary.vue"
import CheckoutAddressForm from "./CheckoutAddressForm.vue"
import { useCheckoutFlow } from "~/composables/useCheckoutFlow"

const { submitOrder } = useCheckoutFlow()
</script>
<template>
  <section class="checkout-panel">
    <PriceSummary />
    <CheckoutAddressForm />
    <UiButton label="Confirm" @click="submitOrder('v-1')" />
  </section>
</template>
