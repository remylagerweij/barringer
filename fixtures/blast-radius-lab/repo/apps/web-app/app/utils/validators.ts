import { validatePostalCode } from "@lab/domain"

export function isValidDutchAddress(zip: string): boolean {
  return validatePostalCode(zip)
}
