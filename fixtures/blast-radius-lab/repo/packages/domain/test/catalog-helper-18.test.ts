import { describe, it, expect } from "vitest"
import { helperTag18 } from "../src/catalog-helper-18"
describe("h18", () => { it("ok", () => expect(helperTag18("a")).toBe("18:a")) })
