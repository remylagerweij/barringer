import { describe, it, expect } from "vitest"
import { helperTag5 } from "../src/catalog-helper-5"
describe("h5", () => { it("ok", () => expect(helperTag5("a")).toBe("5:a")) })
