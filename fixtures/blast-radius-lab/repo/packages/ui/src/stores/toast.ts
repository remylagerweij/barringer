import { ref } from "vue"

export function useToastStore() {
  const messages = ref<string[]>([])
  function push(msg: string) {
    messages.value.push(msg)
  }
  return { messages, push }
}
