import path from "node:path"
import { loadConfig } from "../config.js"
import { GraphStore } from "../graph/store.js"
import type { BlastRadiusResult, ExplainResult } from "../types.js"
import { analyzeBlastRadius, type AnalyzeOptions } from "./analyzer.js"

export function explainFromResult(
  target: string,
  result: BlastRadiusResult,
  dbDir?: string,
  repoRoot?: string,
): ExplainResult {
  const normTarget = target.replace(/^\.\//, "")

  // 1. Check direct provenance (deterministic value/style/self_edit or fail_open)
  const chain = result.provenance.get(normTarget)
  if (chain && chain.length > 0) {
    if (chain[0]!.edgeKind === "fail_open") {
      return {
        target: normTarget,
        triggered: true,
        category: "fail_open",
        chain,
        failOpenReasons: result.failOpen.reasons,
      }
    }
    if (
      result.impacted.unitTests.includes(normTarget) ||
      result.impacted.componentTests.includes(normTarget) ||
      result.impacted.modules.includes(normTarget) ||
      result.impacted.components.includes(normTarget) ||
      result.impacted.pages.includes(normTarget)
    ) {
      return {
        target: normTarget,
        triggered: true,
        category: "deterministic",
        chain,
      }
    }
    if (result.impacted.typecheckFiles.includes(normTarget)) {
      return {
        target: normTarget,
        triggered: true,
        category: "typecheck",
        chain,
      }
    }
  }

  // 2. Check E2E GBDT score
  const e2eMatch = result.e2e.find((e) => e.specPath === normTarget)
  if (e2eMatch) {
    return {
      target: normTarget,
      triggered: e2eMatch.tier !== "low-priority",
      category: "e2e_gbdt",
      chain: chain ?? [],
      e2eScore: e2eMatch,
    }
  }

  // 3. Check route target (e.g. "/checkout")
  if (result.impacted.routes.includes(target)) {
    return {
      target,
      triggered: true,
      category: result.failOpen.scope !== "none" ? "fail_open" : "deterministic",
      chain: [],
      failOpenReasons: result.failOpen.scope !== "none" ? result.failOpen.reasons : undefined,
    }
  }

  // 4. Check if blocked by vi.mock() boundary
  let mockBlockedBy: string[] | undefined
  if (dbDir && repoRoot) {
    try {
      const store = new GraphStore(dbDir)
      const files = store.getAllFiles()
      const byPath = new Map(files.map((f) => [f.path, f]))
      const byId = new Map(files.map((f) => [f.id, f]))
      const targetFile = byPath.get(normTarget)
      if (targetFile) {
        const mocks = store.getTestMocks().get(targetFile.id)
        if (mocks && mocks.size > 0) {
          mockBlockedBy = [...mocks].map((id) => byId.get(id)?.path ?? String(id))
        }
      }
      store.close()
    } catch {
      // ignore
    }
  }

  return {
    target: normTarget,
    triggered: false,
    category: "not_triggered",
    chain: [],
    mockBlockedBy,
  }
}

export async function explainTarget(
  repoRoot: string,
  target: string,
  options: AnalyzeOptions = {},
): Promise<ExplainResult> {
  const absRoot = path.resolve(repoRoot)
  const dbDir = options.dbDir ? path.resolve(options.dbDir) : path.join(absRoot, ".barringer")
  await loadConfig(absRoot)
  const result = await analyzeBlastRadius(absRoot, { ...options, dbDir })
  return explainFromResult(target, result, dbDir, absRoot)
}
