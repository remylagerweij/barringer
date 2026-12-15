function neverExportedOrCalled(x: number): number {
  return x * 42
}

export function orphanUtility(input: string): string {
  return input.trim()
}
