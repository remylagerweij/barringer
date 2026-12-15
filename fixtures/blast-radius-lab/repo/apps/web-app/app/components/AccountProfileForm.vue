<script setup lang="ts">
import { ref } from "vue"
import { useUserStore } from "~/stores/user"
const user = useUserStore()
const email = ref("")
async function save() {
  if (!user.canUpdateEmail(email.value)) return
  await $fetch("/api/user/avatar", { method: "POST" })
}
</script>
<template>
  <form class="profile-form" @submit.prevent="save">
    <input v-model="email" />
    <UiButton label="Save" />
  </form>
</template>
