import { describe, it, expect } from "vitest"
import { helperTag16 } from "../src/catalog-helper-16"
describe("h16", () => { it("ok", () => expect(helperTag16("a")).toBe("16:a")) })
