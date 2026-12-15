import { execFileSync } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  rmSync,
  unlinkSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { analyzeBlastRadius } from "../engine/analyzer.js"
import { explainFromResult } from "../engine/explainer.js"
import { buildGraph, GraphStore } from "../index.js"
import type { ExplainResult } from "../types.js"

export interface EvalMutation {
  path: string
  action: "modify" | "create" | "delete"
  find?: string
  replace?: string
}

export interface EvalScenario {
  id: string
  category: string
  description: string
  mutations: EvalMutation[]
  preCoverage?: Array<{ testFile: string; coveredFiles: string[] }>
  expected: {
    mustTriggerTests: string[]
    mustNotTriggerTests: string[]
    expectStyleOnly?: boolean
    mustTriggerTypecheckFiles?: string[]
    mustTriggerRoutes?: string[]
    expectedE2eMustInclude?: string[]
    expectedE2eMustExclude?: string[]
    failOpenScope: "none" | "scoped" | "global"
    failOpenWorkspaces?: string[]
  }
}

export interface ScenarioEvalOutcome {
  id: string
  category: string
  passed: boolean
  elapsedMs: number
  missingTests: string[]
  falsePositiveTraps: string[]
  missingTypecheck: string[]
  missingRoutes: string[]
  missingE2e: string[]
  falsePositiveE2e: string[]
  failOpenMismatch: string | null
  styleUnitLeak: string[]
}

export interface OracleEvalReport {
  totalScenarios: number
  passedScenarios: number
  deterministicRecall: number
  deterministicTP: number
  deterministicFN: number
  trapRejectionRate: number
  trapTotalChecks: number
  trapViolations: number
  typecheckRecall: number
  failOpenAccuracy: number
  e2eRecall: number
  e2eTrapRejectionRate: number
  avgLatencyMs: number
  p95LatencyMs: number
  outcomes: ScenarioEvalOutcome[]
  sampleExplains: {
    deterministic?: ExplainResult
    e2e?: ExplainResult
  }
}

function applyMutation(repoDir: string, mut: EvalMutation): void {
  const full = path.join(repoDir, mut.path)
  if (mut.action === "create") {
    mkdirSync(path.dirname(full), { recursive: true })
    writeFileSync(full, mut.replace ?? "", "utf8")
  } else if (mut.action === "delete") {
    if (existsSync(full)) unlinkSync(full)
  } else {
    const content = readFileSync(full, "utf8")
    if (!mut.find || !content.includes(mut.find)) {
      throw new Error(`Mutation find pattern not found in ${mut.path}`)
    }
    writeFileSync(full, content.replace(mut.find, mut.replace ?? ""), "utf8")
  }
}

export async function runOracleEvaluation(
  labRepoSourceDir: string,
  workDir: string,
  scenarios: EvalScenario[],
): Promise<OracleEvalReport> {
  const repoDir = path.join(workDir, "repo")
  const baselineDbDir = path.join(workDir, "db-baseline")
  const runDbDir = path.join(workDir, "db-run")

  rmSync(workDir, { recursive: true, force: true })
  mkdirSync(workDir, { recursive: true })
  cpSync(labRepoSourceDir, repoDir, { recursive: true })

  execFileSync("git", ["init"], { cwd: repoDir, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "oracle@barringer.local"], {
    cwd: repoDir,
    stdio: "ignore",
  })
  execFileSync("git", ["config", "user.name", "Oracle"], { cwd: repoDir, stdio: "ignore" })
  execFileSync("git", ["add", "."], { cwd: repoDir, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "baseline"], { cwd: repoDir, stdio: "ignore" })

  await buildGraph(repoDir, { dbDir: baselineDbDir, forceFull: true })

  const outcomes: ScenarioEvalOutcome[] = []
  let detTP = 0
  let detFN = 0
  let trapChecks = 0
  let trapViolations = 0
  let tcTP = 0
  let tcFN = 0
  let foCorrect = 0
  let e2eTP = 0
  let e2eFN = 0
  let e2eTrapTotal = 0
  let e2eTrapFail = 0
  const latencies: number[] = []
  const sampleExplains: OracleEvalReport["sampleExplains"] = {}

  for (const sc of scenarios) {
    rmSync(runDbDir, { recursive: true, force: true })
    cpSync(baselineDbDir, runDbDir, { recursive: true })

    if (sc.preCoverage && sc.preCoverage.length > 0) {
      const covEntries: Array<{ testFile: string; targetFile: string }> = []
      for (const pc of sc.preCoverage) {
        for (const cf of pc.coveredFiles) {
          covEntries.push({ testFile: pc.testFile, targetFile: cf })
        }
      }
      const st = new GraphStore(runDbDir)
      st.insertDynamicEdges(covEntries)
      st.close()
    }

    for (const mut of sc.mutations) {
      applyMutation(repoDir, mut)
    }

    const res = await analyzeBlastRadius(repoDir, { dbDir: runDbDir })
    latencies.push(res.timingsMs.totalMs)

    const triggeredAllTests = new Set([...res.impacted.unitTests, ...res.impacted.componentTests])
    const missingTests = sc.expected.mustTriggerTests.filter((t) => !triggeredAllTests.has(t))
    detTP += sc.expected.mustTriggerTests.length - missingTests.length
    detFN += missingTests.length

    const falsePositiveTraps = sc.expected.mustNotTriggerTests.filter((t) =>
      triggeredAllTests.has(t),
    )
    trapChecks += sc.expected.mustNotTriggerTests.length
    trapViolations += falsePositiveTraps.length

    const styleUnitLeak = sc.expected.expectStyleOnly ? [...res.impacted.unitTests] : []

    const tcSet = new Set(res.impacted.typecheckFiles)
    const missingTypecheck = (sc.expected.mustTriggerTypecheckFiles ?? []).filter(
      (f) => !tcSet.has(f),
    )
    tcTP += (sc.expected.mustTriggerTypecheckFiles?.length ?? 0) - missingTypecheck.length
    tcFN += missingTypecheck.length

    const rtSet = new Set(res.impacted.routes)
    const missingRoutes = (sc.expected.mustTriggerRoutes ?? []).filter((r) => !rtSet.has(r))

    const prioritizedE2e = new Set(
      res.e2e.filter((e) => e.tier !== "low-priority").map((e) => e.specPath),
    )
    const missingE2e = (sc.expected.expectedE2eMustInclude ?? []).filter(
      (e) => !prioritizedE2e.has(e),
    )
    e2eTP += (sc.expected.expectedE2eMustInclude?.length ?? 0) - missingE2e.length
    e2eFN += missingE2e.length

    const falsePositiveE2e = (sc.expected.expectedE2eMustExclude ?? []).filter((e) =>
      prioritizedE2e.has(e),
    )
    e2eTrapTotal += sc.expected.expectedE2eMustExclude?.length ?? 0
    e2eTrapFail += falsePositiveE2e.length

    let failOpenMismatch: string | null = null
    if (res.failOpen.scope !== sc.expected.failOpenScope) {
      failOpenMismatch = `expected scope=${sc.expected.failOpenScope}, got=${res.failOpen.scope}`
    } else if (sc.expected.failOpenScope === "scoped" && sc.expected.failOpenWorkspaces) {
      const gotWs = [...res.failOpen.escalatedWorkspaces].sort()
      const expWs = [...sc.expected.failOpenWorkspaces].sort()
      if (JSON.stringify(gotWs) !== JSON.stringify(expWs)) {
        failOpenMismatch = `expected workspaces=${JSON.stringify(expWs)}, got=${JSON.stringify(gotWs)}`
      }
    }
    if (!failOpenMismatch) foCorrect++

    if (sc.id === "tp-03-deep-6-layer-pricing-chain") {
      sampleExplains.deterministic = explainFromResult(
        "apps/web-app/test/component/CheckoutPage.spec.ts",
        res,
        runDbDir,
        repoDir,
      )
      sampleExplains.e2e = explainFromResult(
        "apps/web-app/tests/e2e/checkout.spec.ts",
        res,
        runDbDir,
        repoDir,
      )
    }

    const passed =
      missingTests.length === 0 &&
      falsePositiveTraps.length === 0 &&
      styleUnitLeak.length === 0 &&
      missingTypecheck.length === 0 &&
      missingRoutes.length === 0 &&
      missingE2e.length === 0 &&
      falsePositiveE2e.length === 0 &&
      failOpenMismatch === null

    outcomes.push({
      id: sc.id,
      category: sc.category,
      passed,
      elapsedMs: res.timingsMs.totalMs,
      missingTests,
      falsePositiveTraps,
      missingTypecheck,
      missingRoutes,
      missingE2e,
      falsePositiveE2e,
      failOpenMismatch,
      styleUnitLeak,
    })

    // Revert clean git state
    execFileSync("git", ["checkout", "--", "."], { cwd: repoDir, stdio: "ignore" })
    execFileSync("git", ["clean", "-fd"], { cwd: repoDir, stdio: "ignore" })
  }

  const sortedLat = [...latencies].sort((a, b) => a - b)
  const p95 = sortedLat[Math.min(sortedLat.length - 1, Math.floor(sortedLat.length * 0.95))] ?? 0
  const avg = latencies.reduce((a, b) => a + b, 0) / Math.max(1, latencies.length)

  return {
    totalScenarios: scenarios.length,
    passedScenarios: outcomes.filter((o) => o.passed).length,
    deterministicRecall: detTP + detFN > 0 ? +(detTP / (detTP + detFN)).toFixed(4) : 1,
    deterministicTP: detTP,
    deterministicFN: detFN,
    trapRejectionRate:
      trapChecks > 0 ? +((trapChecks - trapViolations) / trapChecks).toFixed(4) : 1,
    trapTotalChecks: trapChecks,
    trapViolations,
    typecheckRecall: tcTP + tcFN > 0 ? +(tcTP / (tcTP + tcFN)).toFixed(4) : 1,
    failOpenAccuracy: +(foCorrect / Math.max(1, scenarios.length)).toFixed(4),
    e2eRecall: e2eTP + e2eFN > 0 ? +(e2eTP / (e2eTP + e2eFN)).toFixed(4) : 1,
    e2eTrapRejectionRate:
      e2eTrapTotal > 0 ? +((e2eTrapTotal - e2eTrapFail) / e2eTrapTotal).toFixed(4) : 1,
    avgLatencyMs: +avg.toFixed(2),
    p95LatencyMs: +p95.toFixed(2),
    outcomes,
    sampleExplains,
  }
}
