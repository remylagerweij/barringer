import { describe, it, expect } from "vitest"
import { helperTag13 } from "../src/catalog-helper-13"
describe("h13", () => { it("ok", () => expect(helperTag13("a")).toBe("13:a")) })
