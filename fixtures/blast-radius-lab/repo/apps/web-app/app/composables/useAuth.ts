import { useUserStore } from "../stores/user"

export function useAuth() {
  const user = useUserStore()
  function isAuthenticated(): boolean {
    return user.session.value !== null
  }
  return { isAuthenticated, user }
}
