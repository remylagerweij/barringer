import { describe, it, expect } from "vitest"
import * as m from "../../app/composables/useAdminMetrics"
describe("metrics", () => { it("loads", () => expect(m).toBeDefined()) })
