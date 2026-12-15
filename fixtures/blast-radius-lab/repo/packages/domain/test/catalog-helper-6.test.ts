import { describe, it, expect } from "vitest"
import { helperTag6 } from "../src/catalog-helper-6"
describe("h6", () => { it("ok", () => expect(helperTag6("a")).toBe("6:a")) })
