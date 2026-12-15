import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { describe, expect, it } from "vitest"
import { ORACLE_SCENARIOS } from "./scenarios.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, "../repo")

describe("Blast Radius Oracle Ground-Truth Manifest", () => {
  it("contains at least 60 curated scenarios with unique IDs", () => {
    expect(ORACLE_SCENARIOS.length).toBeGreaterThanOrEqual(60)
    const ids = new Set(ORACLE_SCENARIOS.map((s) => s.id))
    expect(ids.size).toBe(ORACLE_SCENARIOS.length)
  })

  it("references only existing repo files and valid mutations", () => {
    for (const scenario of ORACLE_SCENARIOS) {
      const createdInScenario = new Set(
        scenario.mutations.filter((m) => m.action === "create").map((m) => m.path),
      )

      for (const mut of scenario.mutations) {
        const fullPath = path.join(REPO_ROOT, mut.path)
        if (mut.action === "modify") {
          expect(existsSync(fullPath), `[${scenario.id}] missing file: ${mut.path}`).toBe(true)
          const content = readFileSync(fullPath, "utf8")
          expect(mut.find, `[${scenario.id}] missing find string`).toBeTruthy()
          expect(
            content.includes(mut.find!),
            `[${scenario.id}] find string not found in ${mut.path}:\n${mut.find}`,
          ).toBe(true)
          expect(mut.replace, `[${scenario.id}] missing replace string`).toBeDefined()
          expect(mut.replace).not.toBe(mut.find)
        } else if (mut.action === "create") {
          expect(
            existsSync(fullPath),
            `[${scenario.id}] create path already exists: ${mut.path}`,
          ).toBe(false)
          expect(mut.replace, `[${scenario.id}] missing create content`).toBeTruthy()
        } else if (mut.action === "delete") {
          expect(existsSync(fullPath), `[${scenario.id}] delete path missing: ${mut.path}`).toBe(
            true,
          )
        }
      }

      const checkRefs = [
        ...scenario.expected.mustTriggerTests,
        ...scenario.expected.mustNotTriggerTests,
        ...(scenario.expected.mustTriggerTypecheckFiles ?? []),
        ...(scenario.expected.expectedE2eMustInclude ?? []),
        ...(scenario.expected.expectedE2eMustExclude ?? []),
      ]
      for (const ref of checkRefs) {
        if (createdInScenario.has(ref)) continue
        expect(
          existsSync(path.join(REPO_ROOT, ref)),
          `[${scenario.id}] missing expected file: ${ref}`,
        ).toBe(true)
      }
    }
  })
})
