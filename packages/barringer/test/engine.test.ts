import { execFileSync } from "node:child_process"
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { parse as parseSfc } from "@vue/compiler-sfc"
import { parseSync } from "oxc-parser"
import { describe, expect, it } from "vitest"
import {
  analyzeBlastRadius,
  buildGraph,
  CsrGraph,
  EDGE_KIND_CODE,
  explainTarget,
  exportCoFailureHistory,
  extractFileFacts,
  extractPrismaFacts,
  GbdtClassifier,
  hashAstType,
  hashAstValue,
  hashVueTemplateAst,
  importCoFailureHistory,
  ingestCoverage,
  normalizeCssAndHash,
  recordCiResults,
  syncGraph,
  trainE2eModel,
} from "../src/index.js"
import { parseFilesParallel } from "../src/parser/worker-pool.js"

describe("Canonical Tri-Channel AST Hashing", () => {
  it("produces identical valueHash across comments, formatting, quotes, and TS type refactors", () => {
    const a = `
      export function calc(x: number): number {
        return (x as number) * 2
      }
    `
    const b = `
      /** Multiplies by 2 */
      export function calc(x: Readonly<number> | number): bigint | number {
        // comment
        return x * 2;
      }
    `
    const pa = parseSync("a.ts", a, { rawTransfer: true })
    const pb = parseSync("b.ts", b, { rawTransfer: true })
    expect(hashAstValue(pa.program)).toBe(hashAstValue(pb.program))
    expect(hashAstType(pa.program)).not.toBe(hashAstType(pb.program))

    const big = parseSync("big.ts", `export const x = 42n; export const re = /foo/gi`, {
      rawTransfer: true,
    })
    expect(hashAstValue(big.program)).toHaveLength(16)
  })

  it("ignores Vue template HTML comments and CSS comments", () => {
    const sfc1 = parseSfc(
      `<template><div><span>Hi</span></div></template><style>.a { color: red; }</style>`,
    )
    const sfc2 = parseSfc(
      `<template><!-- ignored --><div><span>Hi</span></div></template><style>/* comment */\n.a {\n  color: red;\n}</style>`,
    )
    expect(hashVueTemplateAst(sfc1.descriptor.template?.ast)).toBe(
      hashVueTemplateAst(sfc2.descriptor.template?.ast),
    )
    expect(normalizeCssAndHash(sfc1.descriptor.styles.map((s) => s.content))).toBe(
      normalizeCssAndHash(sfc2.descriptor.styles.map((s) => s.content)),
    )
  })
})

describe("Extractor & Edge Semantics", () => {
  it("distinguishes full vi.mock, partial importOriginal, dynamic imports, and Playwright E2E routes", () => {
    const mockTest = `
      import { vi } from "vitest"
      vi.mock("./full", () => ({ a: 1 }))
      vi.mock("./partial", async (importOriginal) => ({ ...(await importOriginal()) }))
    `
    const facts = extractFileFacts("a.test.ts", mockTest, "test_unit")
    expect(facts.mocks).toEqual([
      { specifier: "./full", isPartial: false },
      { specifier: "./partial", isPartial: true },
    ])

    const dynCode = `export const load = (x: string) => import("./widgets/" + x)`
    const dynFacts = extractFileFacts("loader.ts", dynCode, "source")
    expect(dynFacts.hasDynamicImport).toBe(true)

    const e2eCode = `
      test.describe("Dealers @dealers @core", () => {
        test("mocked", async ({ page }) => {
          await page.route("**/api/dealers*", r => r.fulfill({ status: 200 }))
          await page.goto("/dealers")
        })
      })
    `
    const e2eFacts = extractFileFacts("dealers.spec.ts", e2eCode, "test_e2e")
    expect(e2eFacts.e2eMeta?.visitedRoutes).toContain("/dealers")
    expect(e2eFacts.e2eMeta?.mockedApiRoutes).toContain("/api/dealers")
    expect(e2eFacts.e2eMeta?.tags).toContain("dealers")
    expect(e2eFacts.e2eMeta?.tags).toContain("core")
  })
})

describe("Binary CSR Roundtrip & Reverse BFS", () => {
  it("saves, loads, and traverses reverse edges accurately", () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "br-csr-"))
    try {
      const csrPath = path.join(tmp, "graph.csr.bin")
      const symToFile = new Map([
        [1, 1],
        [2, 2],
        [3, 3],
        [4, 4],
      ])
      const csr = CsrGraph.buildFromEdges(7, 4, 4, symToFile, [
        { srcSymbolId: 2, dstSymbolId: 1, edgeKindCode: EDGE_KIND_CODE.value },
        { srcSymbolId: 3, dstSymbolId: 2, edgeKindCode: EDGE_KIND_CODE.reexport },
        { srcSymbolId: 4, dstSymbolId: 3, edgeKindCode: EDGE_KIND_CODE.type },
      ])
      csr.save(csrPath)
      const loaded = CsrGraph.load(csrPath)!
      expect(loaded).not.toBeNull()
      expect(loaded.generation).toBe(7)
      expect(loaded.edgeCount).toBe(3)

      const valMask = new Uint8Array(16)
      valMask[EDGE_KIND_CODE.value] = 1
      valMask[EDGE_KIND_CODE.reexport] = 1
      const reach = loaded.reverseBfs([1], valMask)
      expect([...reach.visitedSymbols.keys()].sort()).toEqual([1, 2, 3])
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})

describe("Pure-TS GBDT Classifier & Saabas Attribution", () => {
  it("satisfies baseScore + sum(contributions) === logit and separates classes", () => {
    const X = [
      [1, 1, 0, 1],
      [1, 0.8, 0, 1],
      [1, 0.5, 0, 1],
      [0, 0, 1, 0],
      [0, 0.1, 1, 0],
      [0, 0, 0, 0],
    ]
    const y = [1, 1, 1, 0, 0, 0]
    const clf = GbdtClassifier.train(X, y, {
      featureNames: ["routeHit", "dist", "mocked", "sameApp"],
      nEstimators: 20,
      maxDepth: 2,
      learningRate: 0.2,
      minSamplesLeaf: 1,
    })

    const posPred = clf.predict([1, 0.9, 0, 1])
    const negPred = clf.predict([0, 0, 1, 0])
    expect(posPred.probability).toBeGreaterThan(0.75)
    expect(negPred.probability).toBeLessThan(0.25)

    const sumContrib = Object.values(posPred.contributions).reduce((a, b) => a + b, 0)
    expect(posPred.baseScore + sumContrib).toBeCloseTo(posPred.logit, 8)
  })
})

describe("End-to-End Incremental Build, Analyze, Explain & Train", () => {
  it("performs symbol-level incremental analysis and never lets ML override deterministic unit tests", async () => {
    const repo = mkdtempSync(path.join(tmpdir(), "br-e2e-"))
    try {
      mkdirSync(path.join(repo, "packages/core/src"), { recursive: true })
      mkdirSync(path.join(repo, "packages/core/test"), { recursive: true })
      writeFileSync(
        path.join(repo, "package.json"),
        JSON.stringify({ name: "mini", private: true, workspaces: ["packages/*"] }),
      )
      writeFileSync(
        path.join(repo, "packages/core/package.json"),
        JSON.stringify({ name: "@mini/core", exports: { ".": "./src/index.ts" } }),
      )
      writeFileSync(
        path.join(repo, "packages/core/src/math.ts"),
        `export function add(a: number, b: number) { return a + b }\nexport function sub(a: number, b: number) { return a - b }\n`,
      )
      writeFileSync(path.join(repo, "packages/core/src/index.ts"), `export * from "./math"\n`)
      writeFileSync(
        path.join(repo, "packages/core/test/add.test.ts"),
        `import { add } from "../src/index"\nconsole.log(add(1, 2))\n`,
      )
      writeFileSync(
        path.join(repo, "packages/core/test/sub.test.ts"),
        `import { sub } from "../src/index"\nconsole.log(sub(5, 2))\n`,
      )

      execFileSync("git", ["init"], { cwd: repo })
      execFileSync("git", ["config", "user.email", "test@example.com"], { cwd: repo })
      execFileSync("git", ["config", "user.name", "Test"], { cwd: repo })
      execFileSync("git", ["add", "."], { cwd: repo })
      execFileSync("git", ["commit", "-m", "init"], { cwd: repo })

      const buildRes = await buildGraph(repo)
      expect(buildRes.filesScanned).toBe(6)
      expect(buildRes.edgesCount).toBeGreaterThan(0)

      // Edit ONLY `add`, leaving `sub` untouched
      writeFileSync(
        path.join(repo, "packages/core/src/math.ts"),
        `export function add(a: number, b: number) { return a + b + 1 }\nexport function sub(a: number, b: number) { return a - b }\n`,
      )

      const res = await analyzeBlastRadius(repo)
      expect(res.impacted.unitTests).toEqual(["packages/core/test/add.test.ts"])

      const expAdd = await explainTarget(repo, "packages/core/test/add.test.ts")
      expect(expAdd.triggered).toBe(true)
      expect(expAdd.category).toBe("deterministic")
      expect(expAdd.chain.length).toBeGreaterThanOrEqual(2)

      const expSub = await explainTarget(repo, "packages/core/test/sub.test.ts")
      expect(expSub.triggered).toBe(false)

      const syncRes = await syncGraph(repo, { gitHint: true })
      expect(syncRes.reparsedCount).toBe(0) // already synced by analyze

      const trainRes = await trainE2eModel(repo)
      expect(trainRes.modelPath.endsWith("model.json")).toBe(true)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })
})

describe("Extended Coverage: Prisma, Provide/Inject, Dynamic Coverage, CI Telemetry & Worker Pool", () => {
  it("parses Prisma models independently and ignores comments", () => {
    const p1 = `
      datasource db { provider = "postgresql" }
      model Vehicle {
        id String @id
        brand String
      }
      model Dealer {
        id String @id
      }
    `
    const p2 = `
      datasource db { provider = "postgresql" }
      // comment added
      model Vehicle {
        id String @id
        brand String
      }
      model Dealer {
        id String @id
        verified Boolean
      }
    `
    const f1 = extractPrismaFacts(p1)
    const f2 = extractPrismaFacts(p2)
    const map1 = new Map(f1.symbols.map((s) => [s.name, s.valueHash]))
    const map2 = new Map(f2.symbols.map((s) => [s.name, s.valueHash]))
    expect(map1.get("Vehicle")).toBe(map2.get("Vehicle"))
    expect(map1.get("Dealer")).not.toBe(map2.get("Dealer"))
    expect(map1.get("__prisma_config__")).toBe(map2.get("__prisma_config__"))
  })

  it("extracts Vue provide/inject, defineAsyncComponent, CJS require, and Prisma delegate calls", () => {
    const provVue = `<script setup lang="ts">\nimport { provide } from "vue"\nprovide("themeMode", "dark")\n</script>\n<template><slot /></template>`
    const provFacts = extractFileFacts("Provider.vue", provVue, "vue")
    expect(provFacts.symbols.some((s) => s.name === "__provide__:themeMode")).toBe(true)

    const injVue = `<script setup lang="ts">\nimport { inject, defineAsyncComponent } from "vue"\nconst mode = inject("themeMode")\nconst AsyncBody = defineAsyncComponent(() => import("./AsyncBody.vue"))\n</script>\n<template><AsyncBody>{{ mode }}</AsyncBody></template>`
    const injFacts = extractFileFacts("Consumer.vue", injVue, "vue")
    expect(injFacts.provideInjectRefs).toEqual([{ fromSymbol: "default", key: "themeMode" }])
    expect(injFacts.hasDynamicImport).toBe(false)
    expect(
      injFacts.imports.some((i) => i.specifier === "./AsyncBody.vue" && !i.isSideEffectOnly),
    ).toBe(true)

    const repoCode = `
      const helper = require("./helper")
      export async function loadVehicles(prisma: any) {
        return prisma.vehicle.findMany({ where: helper.filter() })
      }
    `
    const repoFacts = extractFileFacts("repo.ts", repoCode, "source")
    expect(repoFacts.prismaModelRefs).toEqual([
      { fromSymbol: "loadVehicles", modelName: "Vehicle" },
    ])
    expect(
      repoFacts.imports.some(
        (i) => i.specifier === "./helper" && i.usedBySymbols.includes("helper"),
      ),
    ).toBe(true)
    expect(repoFacts.intraEdges).toContainEqual({ fromSymbol: "loadVehicles", toSymbol: "helper" })
  })

  it("supports dynamic coverage overlay and CI co-failure JSONL export/import", async () => {
    const repo = mkdtempSync(path.join(tmpdir(), "br-cov-"))
    try {
      mkdirSync(path.join(repo, "packages/core/src"), { recursive: true })
      mkdirSync(path.join(repo, "packages/core/test"), { recursive: true })
      writeFileSync(
        path.join(repo, "package.json"),
        JSON.stringify({ name: "cov", private: true, workspaces: ["packages/*"] }),
      )
      writeFileSync(
        path.join(repo, "packages/core/package.json"),
        JSON.stringify({ name: "@cov/core" }),
      )
      writeFileSync(
        path.join(repo, "packages/core/src/registry.ts"),
        `export function dispatch(k: string) { return k === "a" ? 1 : 2 }\n`,
      )
      writeFileSync(
        path.join(repo, "packages/core/test/registry.test.ts"),
        `describe("reg", () => { it("ok", () => expect(1).toBe(1)) })\n`,
      )

      execFileSync("git", ["init"], { cwd: repo })
      execFileSync("git", ["config", "user.email", "t@e.com"], { cwd: repo })
      execFileSync("git", ["config", "user.name", "T"], { cwd: repo })
      execFileSync("git", ["add", "."], { cwd: repo })
      execFileSync("git", ["commit", "-m", "init"], { cwd: repo })

      await buildGraph(repo)

      // Before dynamic coverage: registry.test.ts has no static import edge to registry.ts
      writeFileSync(
        path.join(repo, "packages/core/src/registry.ts"),
        `export function dispatch(k: string) { return k === "a" ? 10 : 2 }\n`,
      )
      const beforeCov = await analyzeBlastRadius(repo)
      expect(beforeCov.impacted.unitTests).toEqual([])

      // Ingest dynamic V8 coverage overlay mapping registry.test.ts -> registry.ts
      const covPath = path.join(repo, ".cov.json")
      writeFileSync(
        covPath,
        JSON.stringify([
          {
            testFile: "packages/core/test/registry.test.ts",
            coveredFiles: ["packages/core/src/registry.ts"],
          },
        ]),
      )
      const ingRes = await ingestCoverage(repo, covPath)
      expect(ingRes.edgesIngested).toBe(1)

      const afterCov = await analyzeBlastRadius(repo)
      expect(afterCov.impacted.unitTests).toEqual(["packages/core/test/registry.test.ts"])
      const exp = await explainTarget(repo, "packages/core/test/registry.test.ts")
      expect(exp.chain[0]?.edgeKind).toBe("dynamic_coverage")

      // Record CI results and roundtrip JSONL history
      const resultsFile = path.join(repo, ".ci-res.json")
      const histFile = path.join(repo, ".history.jsonl")
      writeFileSync(
        resultsFile,
        JSON.stringify([{ spec: "apps/web/e2e/home.spec.ts", failed: true }]),
      )
      const rec = await recordCiResults(repo, { resultsFile, appendJsonlPath: histFile })
      expect(rec.pairsRecorded).toBeGreaterThanOrEqual(1)
      const exported = await exportCoFailureHistory(repo, path.join(repo, ".exp.jsonl"))
      expect(exported.rowsExported).toBeGreaterThanOrEqual(1)
      const imported = await importCoFailureHistory(repo, histFile)
      expect(imported.rowsImported).toBeGreaterThanOrEqual(1)
    } finally {
      rmSync(repo, { recursive: true, force: true })
    }
  })

  it("parses >= 250 files in parallel via worker_threads pool", async () => {
    const tmp = mkdtempSync(path.join(tmpdir(), "br-wp-"))
    try {
      const items = []
      for (let i = 0; i < 280; i++) {
        const p = path.join(tmp, `m-${i}.ts`)
        writeFileSync(p, `export function fn${i}(x: number) { return x + ${i} }\n`)
        items.push({ relPath: `m-${i}.ts`, absPath: p, kind: "source" as const, workspace: "." })
      }
      const out = await parseFilesParallel(items, new Map(), new Map())
      expect(out.length).toBe(280)
      expect(out[0]!.facts.symbols.some((s) => s.name === "fn0")).toBe(true)
    } finally {
      rmSync(tmp, { recursive: true, force: true })
    }
  })
})
