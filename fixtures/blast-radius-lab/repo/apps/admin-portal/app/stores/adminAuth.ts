import { ref } from "vue"
import type { UserSession } from "@lab/contracts"
export function useAdminAuthStore() {
  const admin = ref<UserSession | null>(null)
  return { admin }
}
