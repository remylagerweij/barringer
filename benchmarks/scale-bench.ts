import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { fileURLToPath } from "node:url"
import { analyzeBlastRadius, buildGraph, explainTarget } from "../packages/barringer/src/index.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const WORK_DIR = path.join(ROOT, ".bench-cache/scale-5000")
const REPO_DIR = path.join(WORK_DIR, "repo")
const BASE_DB_DIR = path.join(WORK_DIR, "db-baseline")
const RUN_DB_DIR = path.join(WORK_DIR, "db-run")

function emit(rel: string, content: string): void {
  const full = path.join(REPO_DIR, rel)
  mkdirSync(path.dirname(full), { recursive: true })
  writeFileSync(full, content, "utf8")
}

function generate5000FileMonorepo(): number {
  rmSync(WORK_DIR, { recursive: true, force: true })
  mkdirSync(REPO_DIR, { recursive: true })

  let files = 0
  const w = (rel: string, content: string) => {
    emit(rel, content)
    files++
  }

  w(
    "package.json",
    JSON.stringify(
      { name: "scale-5000", private: true, type: "module", workspaces: ["apps/*", "packages/*"] },
      null,
      2,
    ),
  )
  w(
    "packages/domain-core/package.json",
    JSON.stringify(
      { name: "@scale/domain", version: "1.0.0", exports: { ".": "./src/index.ts" } },
      null,
      2,
    ),
  )
  w(
    "packages/shared-ui/package.json",
    JSON.stringify(
      {
        name: "@scale/ui",
        version: "1.0.0",
        exports: { ".": "./src/index.ts" },
        dependencies: { "@scale/domain": "*" },
      },
      null,
      2,
    ),
  )
  w(
    "packages/shared-ui/nuxt.config.ts",
    `export default { components: [{ path: "./src/components", pathPrefix: false }] }\n`,
  )
  w(
    "apps/storefront/package.json",
    JSON.stringify(
      {
        name: "@scale/storefront",
        version: "1.0.0",
        dependencies: { "@scale/domain": "*", "@scale/ui": "*" },
      },
      null,
      2,
    ),
  )
  w(
    "apps/storefront/nuxt.config.ts",
    `export default defineNuxtConfig({ extends: ["../../packages/shared-ui"] })\n`,
  )
  w(
    "apps/storefront/tsconfig.json",
    JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "~/*": ["./app/*"] } } }, null, 2),
  )
  w(
    "apps/backoffice/package.json",
    JSON.stringify(
      {
        name: "@scale/backoffice",
        version: "1.0.0",
        dependencies: { "@scale/domain": "*", "@scale/ui": "*" },
      },
      null,
      2,
    ),
  )
  w(
    "apps/backoffice/nuxt.config.ts",
    `export default defineNuxtConfig({ extends: ["../../packages/shared-ui"] })\n`,
  )
  w(
    "apps/backoffice/tsconfig.json",
    JSON.stringify({ compilerOptions: { baseUrl: ".", paths: { "~/*": ["./app/*"] } } }, null, 2),
  )

  // 500 domain modules + barrel + 200 unit tests
  const domainExports: string[] = []
  for (let i = 0; i < 500; i++) {
    const dep = i > 0 ? `import { fn_${i - 1} } from "./mod-${i - 1}"\n` : ""
    const call = i > 0 ? `fn_${i - 1}(x) + ${i}` : `x + ${i}`
    w(
      `packages/domain-core/src/mod-${i}.ts`,
      `${dep}export function fn_${i}(x: number): number {\n  return ${call}\n}\nexport function unused_${i}(y: number): number {\n  return y * 2\n}\n`,
    )
    domainExports.push(`export { fn_${i}, unused_${i} } from "./mod-${i}"`)
  }
  w("packages/domain-core/src/index.ts", domainExports.join("\n") + "\n")

  for (let i = 0; i < 200; i++) {
    const target = i * 2
    w(
      `packages/domain-core/test/mod-${i}.test.ts`,
      `import { describe, it, expect } from "vitest"\nimport { fn_${target} } from "../src/index"\ndescribe("m${i}", () => { it("ok", () => expect(fn_${target}(1)).toBeGreaterThan(0)) })\n`,
    )
  }

  // 500 shared UI components + barrel + 250 component specs
  const uiExports: string[] = []
  for (let i = 0; i < 500; i++) {
    const modIdx = i % 500
    w(
      `packages/shared-ui/src/components/UiItem${i}.vue`,
      `<script setup lang="ts">\nimport { fn_${modIdx} } from "@scale/domain"\nconst props = defineProps<{ n: number }>()\nconst val = fn_${modIdx}(props.n)\n</script>\n<template><span>{{ val }}</span></template>\n`,
    )
    uiExports.push(`export { default as UiItem${i} } from "./components/UiItem${i}.vue"`)
  }
  w("packages/shared-ui/src/index.ts", uiExports.join("\n") + "\n")

  for (let i = 0; i < 250; i++) {
    w(
      `packages/shared-ui/test/UiItem${i}.spec.ts`,
      `import { describe, it, expect } from "vitest"\nimport Comp from "../src/components/UiItem${i}.vue"\ndescribe("ui${i}", () => { it("renders", () => expect(Comp).toBeDefined()) })\n`,
    )
  }

  // apps/storefront: 100 stores/composables, 1200 components, 250 pages, 200 API routes, 800 unit tests, 500 component tests, 150 E2E specs
  for (let i = 0; i < 100; i++) {
    w(
      `apps/storefront/app/composables/useFeature${i}.ts`,
      `import { fn_${i * 4} } from "@scale/domain"\nexport function useFeature${i}() { return { run: (n: number) => fn_${i * 4}(n) } }\n`,
    )
  }
  for (let i = 0; i < 1200; i++) {
    const featIdx = i % 100
    const uiIdx = i % 500
    w(
      `apps/storefront/app/components/FeatureBox${i}.vue`,
      `<script setup lang="ts">\nimport { useFeature${featIdx} } from "~/composables/useFeature${featIdx}"\nconst { run } = useFeature${featIdx}()\n</script>\n<template><div><UiItem${uiIdx} :n="run(1)" /></div></template>\n`,
    )
  }
  for (let i = 0; i < 250; i++) {
    const compIdx = i * 4
    const apiIdx = i % 200
    w(
      `apps/storefront/app/pages/section-${i}.vue`,
      `<script setup lang="ts">\nimport FeatureBox${compIdx} from "~/components/FeatureBox${compIdx}.vue"\nconst data = await $fetch("/api/ep-${apiIdx}")\n</script>\n<template><FeatureBox${compIdx} /><span>{{ data }}</span></template>\n`,
    )
  }
  for (let i = 0; i < 200; i++) {
    w(
      `apps/storefront/server/api/ep-${i}.get.ts`,
      `import { fn_${i * 2} } from "@scale/domain"\nexport default function handler() { return { ok: fn_${i * 2}(1) } }\n`,
    )
  }
  for (let i = 0; i < 800; i++) {
    const featIdx = i % 100
    w(
      `apps/storefront/test/unit/feature-${i}.test.ts`,
      `import { describe, it, expect } from "vitest"\nimport { useFeature${featIdx} } from "../../app/composables/useFeature${featIdx}"\ndescribe("f${i}", () => { it("ok", () => expect(useFeature${featIdx}().run(1)).toBeGreaterThanOrEqual(0)) })\n`,
    )
  }
  for (let i = 0; i < 500; i++) {
    w(
      `apps/storefront/test/component/FeatureBox${i}.spec.ts`,
      `import { describe, it, expect } from "vitest"\nimport Comp from "../../app/components/FeatureBox${i}.vue"\ndescribe("c${i}", () => { it("ok", () => expect(Comp).toBeDefined()) })\n`,
    )
  }
  for (let i = 0; i < 150; i++) {
    const pageIdx = i % 250
    w(
      `apps/storefront/tests/e2e/flow-${i}.spec.ts`,
      `import { test, expect } from "@playwright/test"\ntest("flow ${i}", async ({ page }) => { await page.goto("/section-${pageIdx}"); expect(page).toBeDefined() })\n`,
    )
  }

  // apps/backoffice: remaining ~340 files to exceed 5,000 total
  for (let i = 0; i < 200; i++) {
    w(
      `apps/backoffice/app/components/BoWidget${i}.vue`,
      `<script setup lang="ts">\nimport { fn_${i + 200} } from "@scale/domain"\nconst v = fn_${i + 200}(2)\n</script>\n<template><div>{{ v }}</div></template>\n`,
    )
  }
  for (let i = 0; i < 145; i++) {
    const wIdx = i % 200
    w(
      `apps/backoffice/test/unit/bo-${i}.test.ts`,
      `import { describe, it, expect } from "vitest"\nimport { fn_${wIdx + 200} } from "@scale/domain"\ndescribe("bo${i}", () => { it("ok", () => expect(fn_${wIdx + 200}(1)).toBeGreaterThan(0)) })\n`,
    )
  }

  return files
}

function stats(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  const median =
    sorted.length % 2 === 0 ? (sorted[mid - 1]! + sorted[mid]!) / 2 : (sorted[mid] ?? 0)
  const p95 = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * 0.95))] ?? 0
  return { median: +median.toFixed(2), p95: +p95.toFixed(2) }
}

async function benchDiffSize(label: string, filePaths: string[], iterations = 7) {
  const totals: number[] = []
  const syncs: number[] = []
  const analyzes: number[] = []
  let lastResult: Awaited<ReturnType<typeof analyzeBlastRadius>> | null = null

  for (let iter = 0; iter < iterations; iter++) {
    rmSync(RUN_DB_DIR, { recursive: true, force: true })
    cpSync(BASE_DB_DIR, RUN_DB_DIR, { recursive: true })

    for (const rel of filePaths) {
      const full = path.join(REPO_DIR, rel)
      const orig = readFileSync(full, "utf8")
      writeFileSync(full, orig.replace("return ", "return 1 + "), "utf8")
    }

    const res = await analyzeBlastRadius(REPO_DIR, { dbDir: RUN_DB_DIR })
    totals.push(res.timingsMs.totalMs)
    syncs.push(res.timingsMs.syncMs)
    analyzes.push(res.timingsMs.analyzeMs)
    lastResult = res

    execFileSync("git", ["checkout", "--", "."], { cwd: REPO_DIR, stdio: "ignore" })
  }

  return {
    label,
    filesChanged: filePaths.length,
    totalMs: stats(totals),
    syncMs: stats(syncs),
    analyzeMs: stats(analyzes),
    impactedUnitTests: lastResult?.impacted.unitTests.length ?? 0,
    impactedCompTests: lastResult?.impacted.componentTests.length ?? 0,
    impactedRoutes: lastResult?.impacted.routes.length ?? 0,
  }
}

async function main() {
  console.log("Generating 5,000-file synthetic monorepo...")
  const tGen = performance.now()
  const totalFiles = generate5000FileMonorepo()
  execFileSync("git", ["init"], { cwd: REPO_DIR, stdio: "ignore" })
  execFileSync("git", ["config", "user.email", "bench@barringer.local"], {
    cwd: REPO_DIR,
    stdio: "ignore",
  })
  execFileSync("git", ["config", "user.name", "Bench"], { cwd: REPO_DIR, stdio: "ignore" })
  execFileSync("git", ["add", "."], { cwd: REPO_DIR, stdio: "ignore" })
  execFileSync("git", ["commit", "-m", "baseline 5000"], { cwd: REPO_DIR, stdio: "ignore" })
  console.log(`Generated ${totalFiles} files in ${(performance.now() - tGen).toFixed(0)}ms`)

  const coldRes = await buildGraph(REPO_DIR, { dbDir: BASE_DB_DIR, forceFull: true })
  const dbSizeKB = +(statSync(path.join(BASE_DB_DIR, "graph.db")).size / 1024).toFixed(1)
  const csrSizeKB = +(statSync(path.join(BASE_DB_DIR, "graph.csr.bin")).size / 1024).toFixed(1)

  // Warmup once
  await benchDiffSize("warmup", ["packages/domain-core/src/mod-499.ts"], 1)

  const small = await benchDiffSize(
    "small (1 leaf file)",
    ["packages/domain-core/src/mod-490.ts"],
    7,
  )
  const medium = await benchDiffSize(
    "medium (15 files)",
    Array.from({ length: 15 }, (_, i) => `packages/domain-core/src/mod-${400 + i}.ts`),
    7,
  )
  const large = await benchDiffSize(
    "large (100 files)",
    Array.from({ length: 100 }, (_, i) => `packages/domain-core/src/mod-${300 + i}.ts`),
    5,
  )

  // Measure explain latency
  rmSync(RUN_DB_DIR, { recursive: true, force: true })
  cpSync(BASE_DB_DIR, RUN_DB_DIR, { recursive: true })
  const leafPath = path.join(REPO_DIR, "packages/domain-core/src/mod-480.ts")
  writeFileSync(leafPath, readFileSync(leafPath, "utf8").replace("return ", "return 1 + "), "utf8")
  const tExp = performance.now()
  const exp = await explainTarget(
    REPO_DIR,
    "apps/storefront/test/component/FeatureBox480.spec.ts",
    {
      dbDir: RUN_DB_DIR,
    },
  )
  const explainMs = +(performance.now() - tExp).toFixed(2)
  execFileSync("git", ["checkout", "--", "."], { cwd: REPO_DIR, stdio: "ignore" })

  const mem = process.memoryUsage()
  const summary = {
    coldBuild: coldRes,
    diskSizeKB: {
      graphDb: dbSizeKB,
      graphCsrBin: csrSizeKB,
      total: +(dbSizeKB + csrSizeKB).toFixed(1),
    },
    memoryMB: {
      rss: +(mem.rss / (1024 * 1024)).toFixed(1),
      heapUsed: +(mem.heapUsed / (1024 * 1024)).toFixed(1),
    },
    warmQueries: [small, medium, large],
    explainLatencyMs: explainMs,
    explainChainLength: exp.chain.length,
  }
  console.log(JSON.stringify(summary, null, 2))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
