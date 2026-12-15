import { useToastStore } from "@lab/ui/stores/toast"

export function useNotifications() {
  const toast = useToastStore()
  function notifySaved() {
    toast.push("Saved")
  }
  return { notifySaved }
}
