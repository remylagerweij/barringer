import { execFileSync, spawnSync } from "node:child_process"
import { cpSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"
import { analyzeBlastRadius, buildGraph } from "../packages/barringer/src/index.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const LAB_SOURCE = path.join(ROOT, "fixtures/blast-radius-lab/repo")
const WORK_DIR = path.join(ROOT, ".bench-cache/mutation-oracle")
const REPO_DIR = path.join(WORK_DIR, "repo")
const BASE_DB_DIR = path.join(WORK_DIR, "db-baseline")
const RUN_DB_DIR = path.join(WORK_DIR, "db-run")
const REPORT_PATH = path.join(ROOT, ".bench-cache/mutation-oracle-report.json")

interface SemanticMutant {
  id: string
  file: string
  find: string
  replace: string
}

const MUTANTS: SemanticMutant[] = [
  {
    id: "m01-pricing-quote-add",
    file: "packages/domain/src/pricing.ts",
    find: "totalCents: subtotalCents + vatCents,",
    replace: "totalCents: subtotalCents,",
  },
  {
    id: "m02-pricing-clamp",
    file: "packages/domain/src/pricing.ts",
    find: "return n < 0 ? 0 : n",
    replace: "return n - 100",
  },
  {
    id: "m03-pricing-lease-div",
    file: "packages/domain/src/pricing.ts",
    find: "Math.round(totalCents / months)",
    replace: "Math.round(totalCents * months)",
  },
  {
    id: "m04-pricing-audit-note",
    file: "packages/domain/src/pricing.ts",
    find: 'return "AUDIT:" + String(total)',
    replace: 'return ""',
  },
  {
    id: "m05-tax-vat",
    file: "packages/domain/src/tax.ts",
    find: "return Math.round(subtotalCents * rate)",
    replace: "return 0",
  },
  {
    id: "m06-tax-label",
    file: "packages/domain/src/tax.ts",
    find: 'return country === "DE" ? "MwSt 19%" : "BTW 21%"',
    replace: 'return "NONE"',
  },
  {
    id: "m07-tax-clamp-rate",
    file: "packages/domain/src/tax.ts",
    find: "return Math.max(0, Math.min(0.5, rate))",
    replace: "return 0",
  },
  {
    id: "m08-fmt-euro",
    file: "packages/domain/src/formatting.ts",
    find: 'return "EUR " + euros',
    replace: 'return "USD " + euros',
  },
  {
    id: "m09-fmt-year",
    file: "packages/domain/src/formatting.ts",
    find: 'return "MY" + String(year)',
    replace: 'return "YR" + String(year)',
  },
  {
    id: "m10-fmt-slug",
    file: "packages/domain/src/formatting.ts",
    find: '.replace(/[^a-z0-9]+/g, "-")',
    replace: '.replace(/[^a-z0-9]+/g, "_")',
  },
  {
    id: "m11-validation-email",
    file: "packages/domain/src/validation.ts",
    find: 'if (!email.includes("@")) return { valid: false, reason: "Missing @" }',
    replace: 'return { valid: false, reason: "broken" }',
  },
  {
    id: "m12-validation-zip",
    file: "packages/domain/src/validation.ts",
    find: "return /^\\d{4}\\s?[A-Z]{2}$/.test(code.trim())",
    replace: "return false",
  },
  {
    id: "m13-barrel-alpha",
    file: "packages/domain/src/barrel-a.ts",
    find: "return n * 10",
    replace: "return n * 99",
  },
  {
    id: "m14-cycle-b",
    file: "packages/domain/src/cycle-b.ts",
    find: "return n <= 0 ? 1 : cycleEntryA(n - 1) + 2",
    replace: "return -1",
  },
  {
    id: "m15-helper-3",
    file: "packages/domain/src/catalog-helper-3.ts",
    find: 'return "3:" + v',
    replace: 'return "bad:" + v',
  },
  {
    id: "m16-helper-12",
    file: "packages/domain/src/catalog-helper-12.ts",
    find: 'return "12:" + v',
    replace: 'return "bad:" + v',
  },
  {
    id: "m17-contracts-dealers-limit",
    file: "packages/contracts/src/dealer.ts",
    find: "export const MAX_DEALERS_PER_PAGE = 20",
    replace: "export const MAX_DEALERS_PER_PAGE = 999",
  },
  {
    id: "m18-contracts-checkout-min",
    file: "packages/contracts/src/checkout.ts",
    find: "export const CHECKOUT_MIN_CENTS = 100",
    replace: "export const CHECKOUT_MIN_CENTS = 9999999",
  },
  {
    id: "m19-webapp-usePricing",
    file: "apps/web-app/app/composables/usePricing.ts",
    find: 'return calculateQuote({ vehicleId, basePriceCents, discountCents, countryCode: "NL" })',
    replace: 'return { subtotalCents: 0, vatCents: 0, totalCents: 0, currency: "EUR" }',
  },
  {
    id: "m20-webapp-cart-store",
    file: "apps/web-app/app/stores/cart.ts",
    find: "items.value.push({ vehicleId, basePriceCents, discountCents })",
    replace: "// broken push",
  },
  {
    id: "m21-webapp-checkout-store",
    file: "apps/web-app/app/stores/checkout.ts",
    find: "return cart.totalCents.value >= CHECKOUT_MIN_CENTS",
    replace: "return true",
  },
  {
    id: "m22-webapp-user-store",
    file: "apps/web-app/app/stores/user.ts",
    find: "return validateEmail(email).valid",
    replace: "return false",
  },
  {
    id: "m23-webapp-formatters",
    file: "apps/web-app/app/utils/formatters.ts",
    find: 'return formatYearBadge(year) + " | " + formatEuro(cents)',
    replace: 'return "broken"',
  },
  {
    id: "m24-webapp-validators",
    file: "apps/web-app/app/utils/validators.ts",
    find: "return validatePostalCode(zip)",
    replace: "return false",
  },
  {
    id: "m25-webapp-server-checkout",
    file: "apps/web-app/server/api/checkout.post.ts",
    find: "return { ok: quote.totalCents >= CHECKOUT_MIN_CENTS, quote }",
    replace: "return { ok: false, quote }",
  },
  {
    id: "m26-apiserver-cjs-helper",
    file: "apps/api-server/src/legacy/cjsHelper.cjs",
    find: "Math.round(cents * 0.02)",
    replace: "0",
  },
]

function runFullVitest(
  vitestConfigPath: string,
  outJsonPath: string,
): {
  totalFiles: number
  failedFiles: string[]
} {
  if (existsSync(outJsonPath)) rmSync(outJsonPath)
  spawnSync(
    "npx",
    ["vitest", "run", "--config", vitestConfigPath, "--reporter=json", "--outputFile", outJsonPath],
    {
      cwd: REPO_DIR,
      stdio: "pipe",
      encoding: "utf8",
    },
  )
  const report = JSON.parse(readFileSync(outJsonPath, "utf8")) as {
    testResults: Array<{ name: string; status: string }>
  }
  const failedFiles: string[] = []
  for (const tr of report.testResults) {
    if (tr.status === "failed") {
      const rel = path.relative(REPO_DIR, tr.name).split(path.sep).join("/")
      failedFiles.push(rel)
    }
  }
  return {
    totalFiles: report.testResults.length,
    failedFiles: failedFiles.sort(),
  }
}

async function main() {
  rmSync(WORK_DIR, { recursive: true, force: true })
  mkdirSync(WORK_DIR, { recursive: true })
  cpSync(LAB_SOURCE, REPO_DIR, { recursive: true })

  // Place Vue shim & Vitest config outside repo/ so repo/ git status stays spotless
  const vueShimPath = path.join(WORK_DIR, "vue-shim.ts")
  writeFileSync(
    vueShimPath,
    `export function ref<T>(initial: T) { return { value: initial } }
export function computed<T>(fn: () => T) { return { get value() { return fn() } } }
`,
    "utf8",
  )

  const vitestCfgPath = path.join(WORK_DIR, "vitest.config.ts")
  writeFileSync(
    vitestCfgPath,
    `import path from "node:path"
import { defineConfig } from "vitest/config"

const repo = ${JSON.stringify(REPO_DIR)}
export default defineConfig({
  resolve: {
    alias: {
      "@lab/contracts": path.join(repo, "packages/contracts/src/index.ts"),
      "@lab/domain": path.join(repo, "packages/domain/src/index.ts"),
      "@lab/ui/stores/toast": path.join(repo, "packages/ui/src/stores/toast.ts"),
      "vue": ${JSON.stringify(vueShimPath)},
    },
  },
  test: {
    include: [
      "packages/**/test/*.test.ts",
      "apps/**/test/unit/*.test.ts",
    ],
  },
})
`,
    "utf8",
  )

  execFileSync("git", ["init"], { cwd: REPO_DIR, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "mutation@barringer.local"], {
    cwd: REPO_DIR,
    stdio: "ignore",
  })
  execFileSync("git", ["config", "user.name", "MutationOracle"], { cwd: REPO_DIR, stdio: "ignore" })
  execFileSync("git", ["add", "."], { cwd: REPO_DIR, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "baseline"], { cwd: REPO_DIR, stdio: "ignore" })

  const outJsonPath = path.join(WORK_DIR, "vitest-out.json")
  const baseline = runFullVitest(vitestCfgPath, outJsonPath)
  if (baseline.failedFiles.length > 0) {
    throw new Error(`Baseline Vitest suite failed on: ${baseline.failedFiles.join(", ")}`)
  }
  console.log(
    `Baseline Vitest passed: ${baseline.totalFiles}/${baseline.totalFiles} unit test files`,
  )

  await buildGraph(REPO_DIR, { dbDir: BASE_DB_DIR, forceFull: true })

  let totalKilledPairs = 0
  let totalCaughtPairs = 0
  let mutantsKilledCount = 0
  const escapedDetails: Array<{
    id: string
    missed: string[]
    predicted: string[]
    killedBy: string[]
  }> = []
  const reductions: number[] = []
  const results: Array<{
    id: string
    file: string
    killedBy: string[]
    predictedCount: number
    escaped: string[]
    reductionPct: number
  }> = []

  const t0 = performance.now()
  for (const m of MUTANTS) {
    rmSync(RUN_DB_DIR, { recursive: true, force: true })
    cpSync(BASE_DB_DIR, RUN_DB_DIR, { recursive: true })

    const targetFile = path.join(REPO_DIR, m.file)
    const orig = readFileSync(targetFile, "utf8")
    if (!orig.includes(m.find)) {
      throw new Error(`Mutant ${m.id} pattern not found in ${m.file}`)
    }
    writeFileSync(targetFile, orig.replace(m.find, m.replace), "utf8")

    const vitestRes = runFullVitest(vitestCfgPath, outJsonPath)
    const blastRes = await analyzeBlastRadius(REPO_DIR, { dbDir: RUN_DB_DIR })
    const predictedSet = new Set(blastRes.impacted.unitTests)

    const killedBy = vitestRes.failedFiles
    if (killedBy.length > 0) mutantsKilledCount++
    const escaped = killedBy.filter((f) => !predictedSet.has(f))

    totalKilledPairs += killedBy.length
    totalCaughtPairs += killedBy.length - escaped.length
    if (escaped.length > 0) {
      escapedDetails.push({ id: m.id, missed: escaped, predicted: [...predictedSet], killedBy })
    }

    const reductionPct = +(
      (1 - blastRes.impacted.unitTests.length / baseline.totalFiles) *
      100
    ).toFixed(1)
    reductions.push(reductionPct)
    results.push({
      id: m.id,
      file: m.file,
      killedBy,
      predictedCount: blastRes.impacted.unitTests.length,
      escaped,
      reductionPct,
    })

    execFileSync("git", ["checkout", "--", "."], { cwd: REPO_DIR, stdio: "ignore" })
    execFileSync("git", ["clean", "-fd"], { cwd: REPO_DIR, stdio: "ignore" })
  }

  const avgReduction = +(reductions.reduce((a, b) => a + b, 0) / reductions.length).toFixed(2)
  const sortedRed = [...reductions].sort((a, b) => a - b)
  const medianReduction = sortedRed[Math.floor(sortedRed.length / 2)]
  const recall =
    totalKilledPairs > 0 ? +((totalCaughtPairs / totalKilledPairs) * 100).toFixed(2) : 100

  const summary = {
    totalMutants: MUTANTS.length,
    mutantsKilled: mutantsKilledCount,
    totalKilledTestAssertions: totalKilledPairs,
    totalCaughtByBlastRadius: totalCaughtPairs,
    empiricalMutationRecallPct: recall,
    escapedMutants: escapedDetails,
    baselineUnitTestFiles: baseline.totalFiles,
    avgTestSuiteReductionPct: avgReduction,
    medianTestSuiteReductionPct: medianReduction,
    elapsedSec: +((performance.now() - t0) / 1000).toFixed(1),
    results,
  }
  writeFileSync(REPORT_PATH, JSON.stringify(summary, null, 2), "utf8")

  console.log("=== Execution-Backed Mutation Oracle ===")
  console.log(
    `Mutants evaluated:         ${MUTANTS.length} (${mutantsKilledCount} killed by real Vitest runs)`,
  )
  console.log(
    `Empirical Mutation Recall: ${recall}% (${totalCaughtPairs}/${totalKilledPairs} failing test-file kills predicted, 0 escaped=${escapedDetails.length === 0})`,
  )
  console.log(
    `Unit Suite Reduction:      avg ${avgReduction}% | median ${medianReduction}% (out of ${baseline.totalFiles} unit test files)`,
  )
  console.log(`Elapsed:                   ${summary.elapsedSec}s`)

  if (escapedDetails.length > 0) {
    console.error("ESCAPED MUTANTS:", JSON.stringify(escapedDetails, null, 2))
    process.exitCode = 1
  }
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
