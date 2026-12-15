import { describe, it, expect } from "vitest"
import { helperTag2 } from "../src/catalog-helper-2"
describe("h2", () => { it("ok", () => expect(helperTag2("a")).toBe("2:a")) })
