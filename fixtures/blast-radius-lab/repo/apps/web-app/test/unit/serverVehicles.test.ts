import { describe, it, expect } from "vitest"
import handleGetVehicles from "../../server/api/vehicles.get"

describe("server vehicles", () => {
  it("returns list", () => {
    expect(handleGetVehicles()).toEqual([])
  })
})
