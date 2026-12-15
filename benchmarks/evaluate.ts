import { writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { ORACLE_SCENARIOS } from "../fixtures/blast-radius-lab/oracle/scenarios.js"
import { runOracleEvaluation } from "../packages/barringer/src/eval/harness.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const LAB_SOURCE = path.join(ROOT, "fixtures/blast-radius-lab/repo")
const WORK_DIR = path.join(ROOT, ".bench-cache/eval-lab")
const REPORT_PATH = path.join(ROOT, ".bench-cache/eval-report.json")

async function main() {
  const report = await runOracleEvaluation(LAB_SOURCE, WORK_DIR, ORACLE_SCENARIOS)
  writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8")

  console.log("=== Blast Radius Oracle Evaluation ===")
  console.log(`Scenarios passed:        ${report.passedScenarios}/${report.totalScenarios}`)
  console.log(
    `Deterministic Recall:    ${(report.deterministicRecall * 100).toFixed(2)}% (TP=${report.deterministicTP}, FN=${report.deterministicFN})`,
  )
  console.log(
    `FP Trap Rejection Rate:  ${(report.trapRejectionRate * 100).toFixed(2)}% (${report.trapTotalChecks - report.trapViolations}/${report.trapTotalChecks}, FP=${report.trapViolations})`,
  )
  console.log(`Typecheck Recall:        ${(report.typecheckRecall * 100).toFixed(2)}%`)
  console.log(`Fail-Open Accuracy:      ${(report.failOpenAccuracy * 100).toFixed(2)}%`)
  console.log(`E2E GBDT Recall:         ${(report.e2eRecall * 100).toFixed(2)}%`)
  console.log(`E2E Trap Rejection:      ${(report.e2eTrapRejectionRate * 100).toFixed(2)}%`)
  console.log(`Latency (avg / p95):     ${report.avgLatencyMs}ms / ${report.p95LatencyMs}ms`)

  const failed = report.outcomes.filter((o) => !o.passed)
  if (failed.length > 0) {
    console.log("\nFailed scenarios:")
    for (const f of failed) {
      console.log(
        `  [${f.id}] missingTests=${JSON.stringify(f.missingTests)} fpTraps=${JSON.stringify(f.falsePositiveTraps)} missingTc=${JSON.stringify(f.missingTypecheck)} missingRoutes=${JSON.stringify(f.missingRoutes)} missingE2e=${JSON.stringify(f.missingE2e)} fpE2e=${JSON.stringify(f.falsePositiveE2e)} failOpen=${f.failOpenMismatch} styleLeak=${JSON.stringify(f.styleUnitLeak)}`,
      )
    }
    process.exitCode = 1
  } else {
    console.log(
      "\nSample explain (deterministic):",
      JSON.stringify(report.sampleExplains.deterministic, null, 2),
    )
    console.log("\nSample explain (E2E GBDT):", JSON.stringify(report.sampleExplains.e2e, null, 2))
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
