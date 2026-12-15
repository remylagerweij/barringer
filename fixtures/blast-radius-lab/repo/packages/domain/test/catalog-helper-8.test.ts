import { describe, it, expect } from "vitest"
import { helperTag8 } from "../src/catalog-helper-8"
describe("h8", () => { it("ok", () => expect(helperTag8("a")).toBe("8:a")) })
