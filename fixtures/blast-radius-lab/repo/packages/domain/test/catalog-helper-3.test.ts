import { describe, it, expect } from "vitest"
import { helperTag3 } from "../src/catalog-helper-3"
describe("h3", () => { it("ok", () => expect(helperTag3("a")).toBe("3:a")) })
