import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { loadConfig } from "./config.js"
import { getChangedFiles, resolveCommit } from "./git/diff.js"
import { GraphStore } from "./graph/store.js"
import { E2eScorer, matchRoutePattern } from "./ml/e2e-scorer.js"
import type { BlastRadiusConfig, E2EFeatureVector } from "./types.js"
import { discoverTopology, toPosix } from "./workspace/discovery.js"

export * from "./types.js"
export * from "./config.js"
export * from "./workspace/discovery.js"
export * from "./parser/ast-hash.js"
export * from "./parser/extract.js"
export * from "./parser/prisma.js"
export * from "./resolver/module-resolver.js"
export * from "./graph/csr.js"
export * from "./graph/store.js"
export * from "./git/diff.js"
export * from "./ml/gbdt.js"
export * from "./ml/e2e-scorer.js"
export * from "./engine/analyzer.js"
export * from "./engine/explainer.js"

export interface BuildOrSyncSummary {
  dbDir: string
  filesScanned: number
  reparsedCount: number
  deletedCount: number
  generation: number
  symbolsCount: number
  edgesCount: number
  routesCount: number
  e2eSpecsCount: number
  elapsedMs: number
}

export async function buildGraph(
  repoRoot: string,
  options?: {
    dbDir?: string
    forceFull?: boolean
    configPath?: string
    configOverride?: BlastRadiusConfig
  },
): Promise<BuildOrSyncSummary> {
  const t0 = performance.now()
  const absRoot = path.resolve(repoRoot)
  const dbDir = options?.dbDir ? path.resolve(options.dbDir) : path.join(absRoot, ".barringer")
  const config = options?.configOverride ?? (await loadConfig(absRoot, options?.configPath))
  const topology = discoverTopology(absRoot, config)
  const store = new GraphStore(dbDir)
  try {
    const syncRes = await store.syncTopologyAsync(topology, {
      forceFull: options?.forceFull ?? true,
    })
    const csr = store.loadOrBuildCsr()
    E2eScorer.loadOrCreate(dbDir)
    const symCount = (
      store.db.prepare("SELECT COUNT(*) AS c FROM symbols").get() as {
        c: number
      }
    ).c
    const routesCount = (
      store.db.prepare("SELECT COUNT(*) AS c FROM routes").get() as {
        c: number
      }
    ).c
    const e2eCount = (
      store.db.prepare("SELECT COUNT(*) AS c FROM e2e_specs").get() as {
        c: number
      }
    ).c
    return {
      dbDir,
      filesScanned: topology.files.length,
      reparsedCount: syncRes.reparsedCount,
      deletedCount: syncRes.deletedCount,
      generation: syncRes.generation,
      symbolsCount: Number(symCount),
      edgesCount: csr.edgeCount,
      routesCount: Number(routesCount),
      e2eSpecsCount: Number(e2eCount),
      elapsedMs: +(performance.now() - t0).toFixed(2),
    }
  } finally {
    store.close()
  }
}

export async function syncGraph(
  repoRoot: string,
  options?: {
    dbDir?: string
    gitHint?: boolean
    configPath?: string
    configOverride?: BlastRadiusConfig
  },
): Promise<BuildOrSyncSummary> {
  const t0 = performance.now()
  const absRoot = path.resolve(repoRoot)
  const dbDir = options?.dbDir ? path.resolve(options.dbDir) : path.join(absRoot, ".barringer")
  const config = options?.configOverride ?? (await loadConfig(absRoot, options?.configPath))
  const topology = discoverTopology(absRoot, config)
  const store = new GraphStore(dbDir)
  try {
    let hintChangedPaths: string[] | undefined
    const graphHead = store.getGraphHead()
    if (
      options?.gitHint &&
      store.getGeneration() > 0 &&
      graphHead &&
      resolveCommit(absRoot, graphHead)
    ) {
      // The hint must span everything since the commit the graph was synced at, not just the
      // working tree: a cache restored from an older commit is otherwise never refreshed.
      try {
        hintChangedPaths = getChangedFiles(absRoot, {
          baseRef: graphHead,
        }).changes.map((c) => c.relPath)
      } catch {
        hintChangedPaths = undefined
      }
    }
    const syncRes = await store.syncTopologyAsync(topology, {
      hintChangedPaths,
    })
    const csr = store.loadOrBuildCsr()
    const symCount = (
      store.db.prepare("SELECT COUNT(*) AS c FROM symbols").get() as {
        c: number
      }
    ).c
    const routesCount = (
      store.db.prepare("SELECT COUNT(*) AS c FROM routes").get() as {
        c: number
      }
    ).c
    const e2eCount = (
      store.db.prepare("SELECT COUNT(*) AS c FROM e2e_specs").get() as {
        c: number
      }
    ).c
    return {
      dbDir,
      filesScanned: topology.files.length,
      reparsedCount: syncRes.reparsedCount,
      deletedCount: syncRes.deletedCount,
      generation: syncRes.generation,
      symbolsCount: Number(symCount),
      edgesCount: csr.edgeCount,
      routesCount: Number(routesCount),
      e2eSpecsCount: Number(e2eCount),
      elapsedMs: +(performance.now() - t0).toFixed(2),
    }
  } finally {
    store.close()
  }
}

export interface TrainingSampleRecord {
  changedFiles: string[]
  e2eSpec: string
  failed: boolean
  features?: E2EFeatureVector
}

export async function trainE2eModel(
  repoRoot: string,
  options?: { dbDir?: string; historyFile?: string },
): Promise<{ samplesUsed: number; modelPath: string }> {
  const absRoot = path.resolve(repoRoot)
  const dbDir = options?.dbDir ? path.resolve(options.dbDir) : path.join(absRoot, ".barringer")
  const store = new GraphStore(dbDir)
  try {
    const samples: Array<{ features: E2EFeatureVector; label: 0 | 1 }> = []
    if (options?.historyFile && existsSync(options.historyFile)) {
      const records = JSON.parse(
        readFileSync(options.historyFile, "utf8"),
      ) as TrainingSampleRecord[]
      for (const rec of records) {
        for (const ch of rec.changedFiles) {
          store.recordCoFailure(ch, rec.e2eSpec, rec.failed)
        }
        if (rec.features) {
          samples.push({ features: rec.features, label: rec.failed ? 1 : 0 })
        }
      }
    }

    // Also synthesize training samples from stored co_failures + e2e_specs
    const coRows = store.db
      .prepare("SELECT changed_path, e2e_spec_path, fail_count, total_runs FROM co_failures")
      .all() as Array<{
      changed_path: string
      e2e_spec_path: string
      fail_count: number
      total_runs: number
    }>
    const specs = store.getE2eSpecs()
    const specMap = new Map(specs.map((s) => [s.filePath, s]))
    const routes = store.getRoutes()

    for (const row of coRows) {
      const spec = specMap.get(row.e2e_spec_path)
      if (!spec) continue
      const rate = (Number(row.fail_count) + 0.5) / (Number(row.total_runs) + 2.0)
      const sameApp = row.changed_path.startsWith(spec.workspace + "/") ? 1 : 0
      const routeHit = routes.some(
        (r) =>
          r.filePath === row.changed_path &&
          spec.visitedRoutes.some((v) => matchRoutePattern(v, r.routePattern)),
      )
        ? 1
        : 0
      samples.push({
        features: {
          directRouteMatch: routeHit,
          apiRouteLiveMatch: 0,
          apiRouteMockedOnly: 0,
          minGraphDistance: routeHit ? 1 : 0.2,
          impactedPublicSymbolCount: 0.2,
          impactedStoreCount: row.changed_path.includes("/stores/") ? 0.25 : 0,
          impactedSharedLayoutOrMiddleware: /\/(layouts|middleware)\//.test(row.changed_path)
            ? 1
            : 0,
          impactedComponentCount: row.changed_path.endsWith(".vue") ? 0.2 : 0,
          styleOnlyChange: 0,
          tagDomainOverlap: 0.2,
          sameApp,
          historicalCoFailureRate: rate,
        },
        label: Number(row.fail_count) > 0 ? 1 : 0,
      })
    }

    E2eScorer.trainAndSave(dbDir, samples)
    return {
      samplesUsed: samples.length,
      modelPath: path.join(dbDir, "model.json"),
    }
  } finally {
    store.close()
  }
}

export async function ingestCoverage(
  repoRoot: string,
  coverageFilePath: string,
  options?: { dbDir?: string; source?: string },
): Promise<{ edgesIngested: number }> {
  const absRoot = path.resolve(repoRoot)
  const dbDir = options?.dbDir ? path.resolve(options.dbDir) : path.join(absRoot, ".barringer")
  const raw = JSON.parse(readFileSync(path.resolve(coverageFilePath), "utf8")) as unknown
  const entries: Array<{
    testFile: string
    targetFile: string
    source?: string
  }> = []

  const normalizeRel = (p: string) => {
    const posix = toPosix(p)
    if (path.isAbsolute(p)) {
      const rel = toPosix(path.relative(absRoot, p))
      return rel.startsWith("..") ? posix : rel
    }
    return posix.replace(/^\.\//, "")
  }

  if (Array.isArray(raw)) {
    for (const item of raw as Array<{
      testFile: string
      coveredFiles: string[]
    }>) {
      const tf = normalizeRel(item.testFile)
      for (const cf of item.coveredFiles ?? []) {
        entries.push({
          testFile: tf,
          targetFile: normalizeRel(cf),
          source: options?.source ?? "coverage",
        })
      }
    }
  } else if (raw && typeof raw === "object") {
    for (const [testKey, fileMap] of Object.entries(
      raw as Record<string, Record<string, { s?: Record<string, number> }>>,
    )) {
      const tf = normalizeRel(testKey)
      if (!fileMap || typeof fileMap !== "object") continue
      for (const [targetKey, cov] of Object.entries(fileMap)) {
        const counts = cov?.s ? Object.values(cov.s) : [1]
        if (counts.some((c) => c > 0)) {
          entries.push({
            testFile: tf,
            targetFile: normalizeRel(targetKey),
            source: options?.source ?? "v8_istanbul",
          })
        }
      }
    }
  }

  const store = new GraphStore(dbDir)
  try {
    const edgesIngested = store.insertDynamicEdges(entries)
    return { edgesIngested }
  } finally {
    store.close()
  }
}

export interface CiRunResultEntry {
  spec: string
  failed: boolean
}

export async function recordCiResults(
  repoRoot: string,
  options: {
    resultsFile: string
    dbDir?: string
    baseRef?: string
    headRef?: string
    appendJsonlPath?: string
  },
): Promise<{ pairsRecorded: number; changedFilesCount: number }> {
  const absRoot = path.resolve(repoRoot)
  const dbDir = options.dbDir ? path.resolve(options.dbDir) : path.join(absRoot, ".barringer")
  const results = JSON.parse(
    readFileSync(path.resolve(options.resultsFile), "utf8"),
  ) as CiRunResultEntry[]
  const diff = getChangedFiles(absRoot, {
    baseRef: options.baseRef,
    headRef: options.headRef,
  })
  const changedFiles = diff.changes.map((c) => c.relPath)

  const store = new GraphStore(dbDir)
  let pairsRecorded = 0
  try {
    store.db.exec("BEGIN")
    for (const r of results) {
      for (const ch of changedFiles) {
        store.recordCoFailure(ch, r.spec, r.failed)
        pairsRecorded++
      }
    }
    store.db.exec("COMMIT")
  } catch (err) {
    store.db.exec("ROLLBACK")
    throw err
  } finally {
    store.close()
  }

  if (options.appendJsonlPath) {
    const line = JSON.stringify({
      ts: Date.now(),
      baseRef: diff.baseRef,
      headRef: diff.headRef,
      changedFiles,
      results,
    })
    appendFileSync(path.resolve(options.appendJsonlPath), line + "\n", "utf8")
  }

  return { pairsRecorded, changedFilesCount: changedFiles.length }
}

export async function exportCoFailureHistory(
  repoRoot: string,
  outPath: string,
  options?: { dbDir?: string },
): Promise<{ rowsExported: number }> {
  const absRoot = path.resolve(repoRoot)
  const dbDir = options?.dbDir ? path.resolve(options.dbDir) : path.join(absRoot, ".barringer")
  const store = new GraphStore(dbDir)
  try {
    const rows = store.db
      .prepare(
        "SELECT changed_path, e2e_spec_path, fail_count, total_runs, last_seen_ts FROM co_failures",
      )
      .all() as Array<Record<string, unknown>>
    const lines = rows.map((r) => JSON.stringify(r)).join("\n")
    writeFileSync(path.resolve(outPath), lines ? lines + "\n" : "", "utf8")
    return { rowsExported: rows.length }
  } finally {
    store.close()
  }
}

export async function importCoFailureHistory(
  repoRoot: string,
  inPath: string,
  options?: { dbDir?: string },
): Promise<{ rowsImported: number }> {
  const absRoot = path.resolve(repoRoot)
  const dbDir = options?.dbDir ? path.resolve(options.dbDir) : path.join(absRoot, ".barringer")
  const content = readFileSync(path.resolve(inPath), "utf8")
  const store = new GraphStore(dbDir)
  let rowsImported = 0
  try {
    const ins = store.db.prepare(`
      INSERT INTO co_failures(changed_path, e2e_spec_path, fail_count, total_runs, last_seen_ts)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(changed_path, e2e_spec_path) DO UPDATE SET
        fail_count = MAX(co_failures.fail_count, excluded.fail_count),
        total_runs = MAX(co_failures.total_runs, excluded.total_runs),
        last_seen_ts = MAX(co_failures.last_seen_ts, excluded.last_seen_ts)
    `)
    store.db.exec("BEGIN")
    for (const line of content.split("\n")) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const row = JSON.parse(trimmed) as {
        changed_path?: string
        e2e_spec_path?: string
        fail_count?: number
        total_runs?: number
        last_seen_ts?: number
        changedFiles?: string[]
        results?: CiRunResultEntry[]
        ts?: number
      }
      if (row.changed_path && row.e2e_spec_path) {
        ins.run(
          row.changed_path,
          row.e2e_spec_path,
          Number(row.fail_count ?? 0),
          Number(row.total_runs ?? 1),
          Number(row.last_seen_ts ?? Date.now()),
        )
        rowsImported++
      } else if (Array.isArray(row.changedFiles) && Array.isArray(row.results)) {
        for (const res of row.results) {
          for (const ch of row.changedFiles) {
            store.recordCoFailure(ch, res.spec, res.failed)
            rowsImported++
          }
        }
      }
    }
    store.db.exec("COMMIT")
    return { rowsImported }
  } catch (err) {
    store.db.exec("ROLLBACK")
    throw err
  } finally {
    store.close()
  }
}
