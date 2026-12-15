import { cycleHelperB } from "./cycle-b"
export function cycleEntryA(n: number): number {
  return n <= 0 ? 0 : cycleHelperB(n - 1) + 1
}
