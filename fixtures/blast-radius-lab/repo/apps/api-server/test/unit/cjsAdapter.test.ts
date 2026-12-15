import { describe, it, expect } from "vitest"
import { getLegacyFee } from "../../src/legacy/cjsAdapter.cjs"
describe("cjs", () => { it("ok", () => expect(getLegacyFee(1000)).toBe(20)) })
