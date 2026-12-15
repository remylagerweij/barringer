import { ref } from "vue"
import type { UserSession } from "@lab/contracts"
import { validateEmail } from "@lab/domain"

export function useUserStore() {
  const session = ref<UserSession | null>(null)
  function canUpdateEmail(email: string): boolean {
    return validateEmail(email).valid
  }
  return { session, canUpdateEmail }
}
