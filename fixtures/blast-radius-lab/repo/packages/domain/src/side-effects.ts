const GLOBAL_BOOT_REGISTRY: string[] = []

GLOBAL_BOOT_REGISTRY.push("domain-v1")

export function getBootRegistry(): string[] {
  return [...GLOBAL_BOOT_REGISTRY]
}
