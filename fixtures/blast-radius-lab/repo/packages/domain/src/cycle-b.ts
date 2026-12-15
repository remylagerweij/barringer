import { cycleEntryA } from "./cycle-a"
export function cycleHelperB(n: number): number {
  return n <= 0 ? 1 : cycleEntryA(n - 1) + 2
}
