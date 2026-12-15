import { describe, it, expect } from "vitest"
import { helperTag1 } from "../src/catalog-helper-1"
describe("h1", () => { it("ok", () => expect(helperTag1("a")).toBe("1:a")) })
