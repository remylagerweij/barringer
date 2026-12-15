import { describe, it, expect } from "vitest"
import { findActiveVehicles } from "../src/vehicleRepo"
describe("vehicleRepo", () => { it("ok", () => expect(typeof findActiveVehicles).toBe("function")) })
