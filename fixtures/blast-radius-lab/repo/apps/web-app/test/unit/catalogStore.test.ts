import { describe, it, expect } from "vitest"
import { useCatalogStore } from "../../app/stores/catalog"

describe("catalog store", () => {
  it("filters", () => {
    expect(useCatalogStore().applyFilter({})).toEqual([])
  })
})
