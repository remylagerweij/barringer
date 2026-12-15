export default function authMiddleware(to: string) {
  return to.startsWith("/account")
}
