import { describe, it, expect } from "vitest"
import { findVerifiedDealers } from "../src/dealerRepo"
describe("dealerRepo", () => { it("ok", () => expect(typeof findVerifiedDealers).toBe("function")) })
