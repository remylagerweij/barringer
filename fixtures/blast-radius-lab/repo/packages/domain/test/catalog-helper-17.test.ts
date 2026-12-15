import { describe, it, expect } from "vitest"
import { helperTag17 } from "../src/catalog-helper-17"
describe("h17", () => { it("ok", () => expect(helperTag17("a")).toBe("17:a")) })
