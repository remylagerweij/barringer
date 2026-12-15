export interface ValidationResult {
  valid: boolean
  reason?: string
}

export function validateEmail(email: string): ValidationResult {
  if (!email.includes("@")) return { valid: false, reason: "Missing @" }
  return { valid: true }
}

export function validatePostalCode(code: string): boolean {
  return /^\d{4}\s?[A-Z]{2}$/.test(code.trim())
}
