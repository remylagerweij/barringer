import { describe, it, expect } from "vitest"
import { helperTag20 } from "../src/catalog-helper-20"
describe("h20", () => { it("ok", () => expect(helperTag20("a")).toBe("20:a")) })
