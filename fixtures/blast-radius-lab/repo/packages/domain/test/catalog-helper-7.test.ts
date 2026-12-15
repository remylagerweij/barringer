import { describe, it, expect } from "vitest"
import { helperTag7 } from "../src/catalog-helper-7"
describe("h7", () => { it("ok", () => expect(helperTag7("a")).toBe("7:a")) })
