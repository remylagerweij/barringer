export interface UserSession {
  userId: string
  email: string
  role: "consumer" | "dealer" | "admin"
}

export interface AuthTokenPayload {
  sub: string
  exp: number
}
