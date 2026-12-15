import { describe, it, expect } from "vitest"
import { helperTag4 } from "../src/catalog-helper-4"
describe("h4", () => { it("ok", () => expect(helperTag4("a")).toBe("4:a")) })
