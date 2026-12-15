import { describe, it, expect } from "vitest"
import { helperTag9 } from "../src/catalog-helper-9"
describe("h9", () => { it("ok", () => expect(helperTag9("a")).toBe("9:a")) })
