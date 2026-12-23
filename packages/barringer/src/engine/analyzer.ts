import { performance } from "node:perf_hooks"
import path from "node:path"
import { classificationKey, isAppShellFile, loadConfig } from "../config.js"
import { existsSync, readFileSync } from "node:fs"
import { parseSync } from "oxc-parser"
import { collectContentRefs, contentRefPatterns, isRepoRootUrl } from "../parser/content-refs.js"
import {
  getChangedFiles,
  mergeBase,
  readFilesAtRefBatch,
  resolveCommit,
  type GitChangedFile,
} from "../git/diff.js"
import { createDataReaderLookup, snapshotOwner } from "./data-readers.js"
import { collectShellImpact, createE2eNavigator, withNestedPages } from "./e2e-scope.js"
import { CsrGraph } from "../graph/csr.js"
import { GraphStore } from "../graph/store.js"
import { E2eScorer, matchRoutePattern } from "../ml/e2e-scorer.js"
import { visitedRouteMatches } from "../parser/e2e-routes.js"
import { extractFileFacts } from "../parser/extract.js"
import {
  EDGE_KIND_CODE,
  type BlastRadiusConfig,
  type BlastRadiusResult,
  type E2EFeatureVector,
  type E2EScoreResult,
  type FailOpenTrigger,
  type ProvenanceHop,
} from "../types.js"
import { classifyFileKind, discoverTopology, type RepoTopology } from "../workspace/discovery.js"

export interface AnalyzeOptions {
  dbDir?: string
  configPath?: string
  configOverride?: BlastRadiusConfig
  baseRef?: string | null
  headRef?: string | null
  staged?: boolean
  e2eMustRunThreshold?: number
  e2eHighThreshold?: number
  /** Optional explicit topology (avoids re-walking when running many scenarios in eval) */
  topology?: RepoTopology
  /** Optional explicit changed files list (for synthetic tests) */
  changedFilesOverride?: GitChangedFile[]
  /** Skip git diff + sync when caller already synced */
  skipSync?: boolean
}

function makeEdgeMask(kinds: Array<keyof typeof EDGE_KIND_CODE>): Uint8Array {
  const mask = new Uint8Array(16)
  for (const k of kinds) mask[EDGE_KIND_CODE[k]] = 1
  return mask
}

const VALUE_EDGE_MASK = makeEdgeMask([
  "value",
  "side_effect",
  "template_component",
  "nuxt_auto_import",
  "api_route",
  "reexport",
  "provide_inject",
  "prisma_model",
])

const STYLE_EDGE_MASK = makeEdgeMask([
  "style",
  "template_component",
  "nuxt_auto_import",
  "reexport",
  "value",
])

const TYPE_EDGE_MASK = makeEdgeMask([
  "type",
  "value",
  "reexport",
  "nuxt_auto_import",
  "template_component",
  "prisma_model",
])

function expandReverseWorkspaceDeps(
  seedWorkspaces: Set<string>,
  reverseDeps: Map<string, Set<string>>,
): string[] {
  const visited = new Set<string>(seedWorkspaces)
  const queue = [...seedWorkspaces]
  while (queue.length > 0) {
    const curr = queue.shift()!
    for (const dep of reverseDeps.get(curr) ?? []) {
      if (!visited.has(dep)) {
        visited.add(dep)
        queue.push(dep)
      }
    }
  }
  return [...visited].sort()
}

function reconstructChain(
  targetSymbolId: number,
  visited: Map<number, { parentSymbol: number; edgeKindCode: number; distance: number }>,
  symMap: Map<number, { fileId: number; filePath: string; name: string; kind: string }>,
  csr: CsrGraph,
): ProvenanceHop[] {
  const chain: ProvenanceHop[] = []
  let curr = targetSymbolId
  const guard = new Set<number>()
  while (curr && !guard.has(curr)) {
    guard.add(curr)
    const info = visited.get(curr)
    if (!info || info.parentSymbol === 0) break
    const fromInfo = symMap.get(info.parentSymbol)
    const toInfo = symMap.get(curr)
    if (fromInfo && toInfo) {
      chain.unshift({
        fromFile: fromInfo.filePath,
        fromSymbol: fromInfo.name,
        edgeKind: csr.getEdgeKindName(info.edgeKindCode),
        toFile: toInfo.filePath,
        toSymbol: toInfo.name,
      })
    }
    curr = info.parentSymbol
  }
  return chain
}

export function analyzeBlastRadius(
  repoRoot: string,
  options: AnalyzeOptions = {},
): Promise<BlastRadiusResult> {
  return analyzeBlastRadiusInternal(repoRoot, options)
}

/** Vitest browser `__screenshots__/<spec>/` and Playwright `<spec>-snapshots/` baselines belong to their spec. */
export function screenshotBaselineOwner(rel: string): string | null {
  const vitest = rel.match(/^(.*?)\/?__screenshots__\/([^/]+\.(?:spec|test)\.[mc]?[jt]sx?)\//)
  if (vitest) return vitest[1] ? `${vitest[1]}/${vitest[2]}` : vitest[2]!
  const pw = rel.match(/^(.*\.(?:spec|test)\.[mc]?[jt]sx?)-snapshots\//)
  return pw ? pw[1]! : null
}

const RUNNER_COMMANDS_IMPORT = /from\s+["'](?:vitest\/browser|@vitest\/browser\/context)["']/

function usesRunnerCommands(absRoot: string, rel: string): boolean {
  try {
    const code = readFileSync(path.join(absRoot, rel), "utf8")
    return RUNNER_COMMANDS_IMPORT.test(code) && /\bcommands\b/.test(code)
  } catch {
    return true
  }
}

/** Path literals in a test and everything it imports: what it can hand to a runner command. */
function pathsNamedBy(
  absRoot: string,
  testId: number,
  fileById: Map<number, { path: string }>,
  importTargets: Map<number, Set<number>>,
): Set<string> {
  const out = new Set<string>()
  const seen = new Set([testId])
  for (const id of seen) {
    const file = fileById.get(id)
    if (!file) continue
    let code = ""
    try {
      code = readFileSync(path.join(absRoot, file.path), "utf8")
    } catch {
      continue
    }
    for (const m of code.matchAll(/["'`]([\w@.-]+(?:\/[\w@.[\]-]+)+)\/?["'`]/g))
      if (!m[1]!.startsWith(".") && !m[1]!.startsWith("@")) out.add(m[1]!)
    // The fixed part of a composed path names the directory it reads from.
    for (const m of code.matchAll(/`([\w@.-]+(?:\/[\w@.[\]-]+)*)\/[^`$/]*\$\{/g)) out.add(m[1]!)
    for (const next of importTargets.get(id) ?? []) seen.add(next)
  }
  return out
}

// Playwright configs feed E2E, which the scorer covers; only Vitest/Vite inputs are unit/component inputs.
const RUNNER_CONFIG = /(?:^|\/)(?:vitest|vite)(?:\.[^/]+)?\.config\.(?:ts|mts|js|mjs|cjs)$/

interface RunnerConfigRef {
  configPath: string
  workspace: string
  /** The config itself or the local module it imports that holds the path. */
  source: string
  re: RegExp
}

/** Test-runner configs that read other paths (commands, plugins, globs) make those paths test inputs. */
function collectRunnerConfigRefs(
  absRoot: string,
  topology: RepoTopology,
): { refs: RunnerConfigRef[]; readsAnyPath: Map<string, string> } {
  const out: RunnerConfigRef[] = []
  // Workspaces whose runner holds the repo root, so a command can open any path a test hands it.
  const readsAnyPath = new Map<string, string>()
  for (const f of topology.files) {
    if (!RUNNER_CONFIG.test(f.relPath) || f.workspace === ".") continue
    const wsRoot = topology.workspaces.get(f.workspace)?.rootDir ?? "."
    // The config and the local modules it imports (commands, plugins) run in the test process.
    const queue = [f.relPath]
    const seen = new Set<string>()
    while (queue.length > 0 && seen.size < 50) {
      const rel = queue.shift()!
      if (seen.has(rel)) continue
      seen.add(rel)
      let code: string
      try {
        code = readFileSync(path.join(absRoot, rel), "utf8")
      } catch {
        continue
      }
      const parsed = parseSync(rel, code)
      for (const lit of collectContentRefs(parsed.program, "config")) {
        if (isRepoRootUrl(lit, rel)) readsAnyPath.set(f.workspace, f.relPath)
        for (const pattern of contentRefPatterns(lit, rel, wsRoot)) {
          out.push({
            configPath: f.relPath,
            workspace: f.workspace,
            source: rel,
            re: new RegExp(pattern),
          })
        }
      }
      for (const imp of parsed.module.staticImports) {
        const spec = imp.moduleRequest.value
        if (!spec.startsWith(".")) continue
        const baseRel = path.posix.normalize(path.posix.join(path.posix.dirname(rel), spec))
        const hit = [
          baseRel,
          `${baseRel}.ts`,
          `${baseRel}.mts`,
          `${baseRel}.js`,
          `${baseRel}.mjs`,
          `${baseRel}/index.ts`,
        ].find((c) => topology.fileMap.has(c))
        if (hit) queue.push(hit)
      }
    }
  }
  return { refs: out, readsAnyPath }
}

async function analyzeBlastRadiusInternal(
  repoRoot: string,
  options: AnalyzeOptions,
): Promise<BlastRadiusResult> {
  const tStart = performance.now()
  const absRoot = path.resolve(repoRoot)
  const dbDir = options.dbDir ? path.resolve(options.dbDir) : path.join(absRoot, ".barringer")
  const config: BlastRadiusConfig =
    options.configOverride ?? (await loadConfig(absRoot, options.configPath))

  // 1. Diff
  const tDiff0 = performance.now()
  const diffRes = options.changedFilesOverride
    ? {
        baseRef: options.baseRef ?? "HEAD",
        headRef: options.headRef ?? null,
        changes: options.changedFilesOverride,
      }
    : getChangedFiles(absRoot, {
        baseRef:
          options.baseRef && options.headRef
            ? (mergeBase(absRoot, options.baseRef, options.headRef) ?? options.baseRef)
            : options.baseRef,
        headRef: options.headRef,
        staged: options.staged,
      })
  const diffMs = performance.now() - tDiff0

  const changedRelPaths = diffRes.changes.map((c) => c.relPath)
  const needsFullDiscovery = diffRes.changes.some(
    (c) =>
      c.status === "A" ||
      c.status === "D" ||
      /(?:^|\/)(?:package\.json|nuxt\.config\.[a-z]+)$/.test(c.relPath),
  )

  const store = new GraphStore(dbDir)
  try {
    const existingGen = store.getGeneration()
    // The graph describes one tree. Analysis is only sound when that tree is the head being judged.
    const checkedOutSha = options.changedFilesOverride ? null : resolveCommit(absRoot, "HEAD")
    const headSha =
      diffRes.headRef && !options.changedFilesOverride
        ? resolveCommit(absRoot, diffRes.headRef)
        : checkedOutSha
    const headNotCheckedOut =
      Boolean(diffRes.headRef) && !options.skipSync && headSha !== null && headSha !== checkedOutSha
    // A graph built with another config holds other files as code, whatever commit it is at.
    const classifiedDifferently =
      existingGen > 0 && store.getClassification() !== classificationKey(config)
    const graphStale =
      classifiedDifferently ||
      (!options.skipSync &&
        !options.changedFilesOverride &&
        existingGen > 0 &&
        store.getGraphHead() !== checkedOutSha)
    const topology =
      options.topology ??
      (!needsFullDiscovery && !graphStale && existingGen > 0
        ? store.loadCachedTopology(absRoot, changedRelPaths)
        : null) ??
      discoverTopology(absRoot, config)

    const sortedWsDirs = [...topology.workspaces.keys()]
      .filter((w) => w !== ".")
      .sort((a, b) => b.length - a.length)
    const inferWorkspace = (rel: string): string => {
      for (const wsDir of sortedWsDirs) {
        if (rel === wsDir || rel.startsWith(wsDir + "/")) return wsDir
      }
      return "."
    }

    // 2. Capture `before` AST facts from baseRef in a single batched git cat-file call
    const beforeTargetPaths: string[] = []
    const afterTargetPaths: string[] = []
    for (const ch of diffRes.changes) {
      const df = topology.fileMap.get(ch.relPath)
      const kind =
        df?.kind ??
        classifyFileKind(ch.relPath, config, topology.e2eTestDirs, topology.e2eTestMatch)
      if (kind === "config" || kind === "other") continue
      if (ch.status !== "A") beforeTargetPaths.push(ch.relPath)
      if (ch.status !== "D") afterTargetPaths.push(ch.relPath)
    }

    const beforeContents = readFilesAtRefBatch(absRoot, diffRes.baseRef, beforeTargetPaths)
    const afterContents = readFilesAtRefBatch(absRoot, diffRes.headRef, afterTargetPaths)

    const beforeFactsMap = new Map<string, ReturnType<typeof extractFileFacts>>()
    for (const rel of beforeTargetPaths) {
      const beforeContent = beforeContents.get(rel)
      if (beforeContent === undefined) continue
      const df = topology.fileMap.get(rel)
      const kind =
        df?.kind ?? classifyFileKind(rel, config, topology.e2eTestDirs, topology.e2eTestMatch)
      const ws = df?.workspace ?? inferWorkspace(rel)
      beforeFactsMap.set(
        rel,
        extractFileFacts(
          rel,
          beforeContent,
          kind,
          topology.nuxtAutoImports.get(ws),
          topology.nitroAutoImports.get(ws),
        ),
      )
    }

    // 3. Incremental Sync of SQLite GraphStore (only on working tree changes when headRef is null)
    const tSync0 = performance.now()
    if (existingGen === 0) {
      await store.syncTopologyAsync(topology, { forceFull: true })
    } else if (graphStale && !headNotCheckedOut) {
      await store.syncTopologyAsync(topology)
    } else if (
      !options.skipSync &&
      changedRelPaths.length > 0 &&
      (diffRes.headRef === null || headSha === checkedOutSha)
    ) {
      store.syncTopology(topology, { hintChangedPaths: changedRelPaths })
    }
    const syncMs = performance.now() - tSync0

    // 4. Load or build CSR
    const tCsr0 = performance.now()
    const csr = store.loadOrBuildCsr()
    const csrMs = performance.now() - tCsr0

    const tAnalyze0 = performance.now()

    const allFiles = store.getAllFiles()
    const fileById = new Map<number, (typeof allFiles)[number]>()
    const fileByPath = new Map<string, (typeof allFiles)[number]>()
    for (const f of allFiles) {
      fileById.set(f.id, f)
      fileByPath.set(f.path, f)
    }

    const symMap = store.getSymbolIdMap()
    const symsByFileId = new Map<number, Array<{ id: number; name: string; kind: string }>>()
    for (const [id, info] of symMap) {
      if (!symsByFileId.has(info.fileId)) symsByFileId.set(info.fileId, [])
      symsByFileId.get(info.fileId)!.push({ id, name: info.name, kind: info.kind })
    }

    // 5. Evaluate Fail-Open Rules (Tier 1 Global & Tier 2 Scoped) & Diff Symbols
    const failOpenReasons: FailOpenTrigger["reasons"] = []
    const failOpenState: { scope: FailOpenTrigger["scope"] } = {
      scope: "none",
    }
    const scopedFailOpenWorkspaces = new Set<string>()
    const e2eFailOpenWorkspaces = new Set<string>()

    const dirtyValueSeeds = new Set<number>()
    const dirtyTypeSeeds = new Set<number>()
    const dirtyStyleSeeds = new Set<number>()
    const dirtySeedsMeta: BlastRadiusResult["dirtySeeds"] = []
    const selfTriggeredTests = new Set<string>()
    const selfTriggeredTypecheck = new Set<string>()
    const provenance = new Map<string, ProvenanceHop[]>()

    if (headNotCheckedOut) {
      failOpenState.scope = "global"
      failOpenReasons.push({
        file: String(diffRes.headRef),
        rule: "head_not_checked_out",
      })
    }

    const markWorkspaceFailOpen = (ws: string, file: string, rule: string) => {
      if (failOpenState.scope !== "global") failOpenState.scope = "scoped"
      scopedFailOpenWorkspaces.add(ws)
      failOpenReasons.push({ file, rule, workspace: ws })
    }

    const contentRefs = store.getContentRefs().map((r) => ({ ...r, re: new RegExp(r.pattern) }))
    const contentHits = new Map<string, string>()
    const { refs: runnerConfigRefs, readsAnyPath } = collectRunnerConfigRefs(absRoot, topology)
    const findDataReaders = createDataReaderLookup({
      absRoot,
      topology,
      fileByPath,
      fileById,
      contentRefs,
      runnerRefs: runnerConfigRefs,
      importTargets: () => store.getImportTargets(),
    })
    const runnerInputHits = new Map<string, { configPath: string; changed: string }>()

    for (const ch of diffRes.changes) {
      const rel = ch.relPath
      for (const ref of contentRefs) {
        if (ref.filePath !== rel && !contentHits.has(ref.filePath) && ref.re.test(rel))
          contentHits.set(ref.filePath, rel)
      }
      const baselineOwner = screenshotBaselineOwner(rel) ?? snapshotOwner(rel)
      if (baselineOwner && !contentHits.has(baselineOwner)) contentHits.set(baselineOwner, rel)
      for (const ref of runnerConfigRefs) {
        if (ref.configPath !== rel && ref.re.test(rel) && !runnerInputHits.has(ref.workspace))
          runnerInputHits.set(ref.workspace, {
            configPath: ref.configPath,
            changed: rel,
          })
      }
      if (config.docIgnorePatterns.some((re) => re.test(rel))) {
        continue
      }

      // Custom scoped workspace rules (e.g., supabase/** -> apps/web)
      const customRule = config.scopedWorkspaceRules.find((r) => r.pattern.test(rel))
      if (customRule) {
        for (const targetWs of customRule.workspaces) {
          markWorkspaceFailOpen(targetWs, rel, "scoped_workspace_rule")
        }
        continue
      }

      // Tier 1: Global Fail-Open
      if (config.globalFailOpenPatterns.some((re) => re.test(rel))) {
        failOpenState.scope = "global"
        failOpenReasons.push({ file: rel, rule: "global_config_or_lockfile" })
        continue
      }

      const df = topology.fileMap.get(rel)
      const ws = df?.workspace ?? fileByPath.get(rel)?.workspace ?? inferWorkspace(rel)
      const kind =
        df?.kind ??
        fileByPath.get(rel)?.kind ??
        classifyFileKind(rel, config, topology.e2eTestDirs, topology.e2eTestMatch)

      // Tier 1: a root file nothing imports (a script CI may run directly) is outside the graph.
      // Root tests, and root code other files import, are analysed like any workspace file.
      const rootRec = ws === "." ? fileByPath.get(rel) : undefined
      const rootInGraph =
        rootRec !== undefined &&
        (kind === "test_unit" ||
          kind === "test_component" ||
          kind === "test_e2e" ||
          ((kind === "source" || kind === "vue" || kind === "css") &&
            store.hasImporters(rootRec.id)))
      if (ws === "." && !rootInGraph) {
        failOpenState.scope = "global"
        failOpenReasons.push({ file: rel, rule: "unmapped_root_file" })
        continue
      }

      // Tier 2: Scoped config / global middleware / layouts / plugins / prisma migrations
      if (config.scopedFailOpenPatterns.some((re) => re.test(rel))) {
        markWorkspaceFailOpen(ws, rel, "scoped_config_or_global_runtime")
        continue
      }

      if (config.appShellFailOpen === "e2e" && isAppShellFile(rel)) e2eFailOpenWorkspaces.add(ws)

      if (kind === "other") {
        const readers = findDataReaders(rel)
        if (readers) {
          for (const reader of readers) if (!contentHits.has(reader)) contentHits.set(reader, rel)
          continue
        }
        // Unknown non-source asset inside a workspace -> scoped fail-open
        markWorkspaceFailOpen(ws, rel, "unmapped_workspace_file")
        continue
      }

      if (ch.status === "D") {
        // Deleted file: seed all symbols that existed before (or file record)
        const fileRec = fileByPath.get(rel)
        if (fileRec) {
          for (const s of symsByFileId.get(fileRec.id) ?? []) {
            dirtyValueSeeds.add(s.id)
            dirtySeedsMeta.push({
              file: rel,
              symbol: s.name,
              channel: "lifecycle",
            })
          }
        }
        continue
      }

      const afterContent = afterContents.get(rel) ?? null
      if (afterContent === null) continue
      const afterFacts = extractFileFacts(
        rel,
        afterContent,
        kind,
        topology.nuxtAutoImports.get(ws),
        topology.nitroAutoImports.get(ws),
      )

      if (afterFacts.parseStatus === "error") {
        markWorkspaceFailOpen(ws, rel, "parse_error")
        continue
      }
      if (afterFacts.hasDynamicImport) {
        if (kind === "test_unit" || kind === "test_component") {
          selfTriggeredTests.add(rel)
          provenance.set(rel, [
            {
              fromFile: rel,
              fromSymbol: "__dynamic_import__",
              edgeKind: "self_edit",
              toFile: rel,
              toSymbol: "__file__",
            },
          ])
        } else if (kind !== "test_e2e") {
          markWorkspaceFailOpen(ws, rel, "dynamic_import_expression")
        }
        continue
      }

      const dbSyms = store.getSymbolsByFilePath(rel)
      const dbSymByName = new Map(dbSyms.map((s) => [s.name, s]))

      if (ch.status === "A") {
        if (kind === "test_unit" || kind === "test_component") {
          selfTriggeredTests.add(rel)
          provenance.set(rel, [
            {
              fromFile: rel,
              fromSymbol: "__file__",
              edgeKind: "self_edit",
              toFile: rel,
              toSymbol: "__file__",
            },
          ])
        }
        for (const sym of afterFacts.symbols) {
          const dbSym = dbSymByName.get(sym.name)
          if (!dbSym) continue
          if (sym.valueHash) {
            dirtyValueSeeds.add(dbSym.id)
            dirtySeedsMeta.push({
              file: rel,
              symbol: sym.name,
              channel: "lifecycle",
            })
          } else if (sym.styleHash) {
            dirtyStyleSeeds.add(dbSym.id)
            dirtySeedsMeta.push({
              file: rel,
              symbol: sym.name,
              channel: "style",
            })
          }
        }
        continue
      }

      // Modified file: compare beforeFacts vs afterFacts
      const beforeFacts = beforeFactsMap.get(rel)
      if (!beforeFacts) {
        for (const s of dbSyms) {
          dirtyValueSeeds.add(s.id)
          dirtySeedsMeta.push({ file: rel, symbol: s.name, channel: "value" })
        }
        continue
      }

      const beforeSymMap = new Map(beforeFacts.symbols.map((s) => [s.name, s]))
      const afterSymMap = new Map(afterFacts.symbols.map((s) => [s.name, s]))

      let anyValueChangedInTest = false
      let anyTypeChangedInTest = false

      for (const [name, afterSym] of afterSymMap) {
        const beforeSym = beforeSymMap.get(name)
        const dbSym = dbSymByName.get(name)
        if (!beforeSym) {
          // New symbol added
          if (afterSym.valueHash) {
            anyValueChangedInTest = true
            if (dbSym) {
              dirtyValueSeeds.add(dbSym.id)
              dirtySeedsMeta.push({
                file: rel,
                symbol: name,
                channel: "value",
              })
            }
          } else if (afterSym.typeHash && dbSym) {
            anyTypeChangedInTest = true
            dirtyTypeSeeds.add(dbSym.id)
            dirtySeedsMeta.push({ file: rel, symbol: name, channel: "type" })
          }
          continue
        }

        const valueChanged = beforeSym.valueHash !== afterSym.valueHash
        const typeChanged = beforeSym.typeHash !== afterSym.typeHash
        const styleChanged = beforeSym.styleHash !== afterSym.styleHash

        if (valueChanged) {
          if (name === "__prisma_config__") {
            markWorkspaceFailOpen(ws, rel, "prisma_datasource_or_generator_change")
          }
          anyValueChangedInTest = true
          if (dbSym) {
            dirtyValueSeeds.add(dbSym.id)
            dirtySeedsMeta.push({ file: rel, symbol: name, channel: "value" })
          }
        } else if (styleChanged) {
          if (dbSym) {
            dirtyStyleSeeds.add(dbSym.id)
            dirtySeedsMeta.push({ file: rel, symbol: name, channel: "style" })
          }
        } else if (typeChanged) {
          anyTypeChangedInTest = true
          if (dbSym) {
            dirtyTypeSeeds.add(dbSym.id)
            dirtySeedsMeta.push({ file: rel, symbol: name, channel: "type" })
          }
        }
      }

      for (const [name, beforeSym] of beforeSymMap) {
        if (!afterSymMap.has(name)) {
          // Deleted symbol
          anyValueChangedInTest = true
          const dbSym = dbSymByName.get(name)
          if (dbSym) {
            if (beforeSym.valueHash) {
              dirtyValueSeeds.add(dbSym.id)
              dirtySeedsMeta.push({
                file: rel,
                symbol: name,
                channel: "value",
              })
            } else {
              dirtyTypeSeeds.add(dbSym.id)
              dirtySeedsMeta.push({ file: rel, symbol: name, channel: "type" })
            }
          }
        }
      }

      if (kind === "test_unit" || kind === "test_component") {
        if (anyValueChangedInTest) {
          selfTriggeredTests.add(rel)
          provenance.set(rel, [
            {
              fromFile: rel,
              fromSymbol: "__module_init__",
              edgeKind: "self_edit",
              toFile: rel,
              toSymbol: "__module_init__",
            },
          ])
        } else if (anyTypeChangedInTest) {
          selfTriggeredTypecheck.add(rel)
        }
      }
    }

    // A runner that reads a whole workspace (it builds or type-checks it) also depends on that
    // workspace's dependencies.
    for (const ref of runnerConfigRefs) {
      if (runnerInputHits.has(ref.workspace)) continue
      for (const [ws, info] of topology.workspaces) {
        if (ws === "." || ws === ref.workspace || !ref.re.test(`${info.rootDir}/package.json`))
          continue
        const changed = changedRelPaths.find((rel) => {
          const from = inferWorkspace(rel)
          return (
            from !== "." &&
            expandReverseWorkspaceDeps(new Set([from]), topology.reverseWorkspaceDeps).includes(ws)
          )
        })
        if (changed !== undefined)
          runnerInputHits.set(ref.workspace, { configPath: ref.configPath, changed })
      }
    }

    // A config's reads reach a test through its custom browser commands, so only command users read them.
    for (const [ws, hit] of runnerInputHits) {
      for (const f of allFiles) {
        if (f.workspace !== ws || (f.kind !== "test_unit" && f.kind !== "test_component")) continue
        if (!usesRunnerCommands(absRoot, f.path)) continue
        selfTriggeredTests.add(f.path)
        if (!provenance.has(f.path)) {
          provenance.set(f.path, [
            {
              fromFile: hit.changed,
              fromSymbol: "__runner_input__",
              edgeKind: "self_edit",
              toFile: hit.configPath,
              toSymbol: "__file__",
            },
          ])
        }
      }
    }

    const importTargets = store.getImportTargets()
    for (const [ws, configPath] of readsAnyPath) {
      for (const f of allFiles) {
        if (f.workspace !== ws || (f.kind !== "test_unit" && f.kind !== "test_component")) continue
        if (selfTriggeredTests.has(f.path) || !usesRunnerCommands(absRoot, f.path)) continue
        const named = [...pathsNamedBy(absRoot, f.id, fileById, importTargets)].filter(
          (p) =>
            changedRelPaths.includes(p) ||
            existsSync(path.join(absRoot, p)) ||
            existsSync(path.join(absRoot, ws, p)),
        )
        const changed = changedRelPaths.find(
          (rel) =>
            named.length === 0 ||
            named.some((p) => [p, `${ws}/${p}`].some((n) => rel === n || rel.startsWith(`${n}/`))),
        )
        if (changed === undefined) continue
        selfTriggeredTests.add(f.path)
        provenance.set(f.path, [
          {
            fromFile: changed,
            fromSymbol: "__runner_input__",
            edgeKind: "self_edit",
            toFile: configPath,
            toSymbol: "__file__",
          },
        ])
      }
    }

    // A test that reads a workspace's directory (a fixture app it builds or runs) also runs that
    // workspace's dependencies, so a change in any of them reaches the test.
    const workspaceReaders = new Map<string, Set<string>>()
    for (const ref of contentRefs) {
      if (!ref.kind.startsWith("test_")) continue
      for (const [ws, info] of topology.workspaces) {
        if (ws === "." || !ref.re.test(`${info.rootDir}/package.json`)) continue
        let readers = workspaceReaders.get(ws)
        if (!readers) workspaceReaders.set(ws, (readers = new Set()))
        readers.add(ref.filePath)
      }
    }
    for (const { testDir, workspace } of topology.e2eServedWorkspaces) {
      for (const f of topology.files) {
        if (f.kind !== "test_e2e" || !f.relPath.startsWith(`${testDir}/`)) continue
        let readers = workspaceReaders.get(workspace)
        if (!readers) workspaceReaders.set(workspace, (readers = new Set()))
        readers.add(f.relPath)
      }
    }
    if (workspaceReaders.size > 0) {
      const changedWorkspaces = new Set<string>()
      for (const ch of diffRes.changes) {
        const ws = topology.fileMap.get(ch.relPath)?.workspace ?? inferWorkspace(ch.relPath)
        const kind =
          topology.fileMap.get(ch.relPath)?.kind ??
          classifyFileKind(ch.relPath, config, topology.e2eTestDirs, topology.e2eTestMatch)
        if (ws !== "." && kind !== "other") changedWorkspaces.add(ws)
      }
      for (const changedWs of changedWorkspaces) {
        for (const dependent of expandReverseWorkspaceDeps(
          new Set([changedWs]),
          topology.reverseWorkspaceDeps,
        )) {
          for (const reader of workspaceReaders.get(dependent) ?? [])
            if (!contentHits.has(reader)) contentHits.set(reader, `${changedWs}/package.json`)
        }
      }
    }

    // Files that read a changed path through a glob, URL or fs literal depend on all of it.
    const contentForcedE2e = new Set<string>()
    for (const [reader, changed] of contentHits) {
      const rec = fileByPath.get(reader)
      if (!rec) continue
      const hop: ProvenanceHop = {
        fromFile: changed,
        fromSymbol: "__content__",
        edgeKind: "self_edit",
        toFile: reader,
        toSymbol: "__file__",
      }
      if (rec.kind === "test_unit" || rec.kind === "test_component") {
        selfTriggeredTests.add(reader)
        if (!provenance.has(reader)) provenance.set(reader, [hop])
      } else if (rec.kind === "test_e2e") {
        contentForcedE2e.add(reader)
        if (!provenance.has(reader)) provenance.set(reader, [hop])
      } else {
        for (const sym of symsByFileId.get(rec.id) ?? []) {
          dirtyValueSeeds.add(sym.id)
          dirtySeedsMeta.push({
            file: reader,
            symbol: sym.name,
            channel: "value",
          })
        }
      }
    }

    const failOpenScope = failOpenState.scope
    const escalatedWorkspaces =
      failOpenScope === "global"
        ? [...topology.workspaces.keys()].filter((w) => w !== ".").sort()
        : failOpenScope === "scoped"
          ? expandReverseWorkspaceDeps(scopedFailOpenWorkspaces, topology.reverseWorkspaceDeps)
          : []

    const failOpen: FailOpenTrigger = {
      scope: failOpenScope,
      reasons: failOpenReasons,
      escalatedWorkspaces,
      e2eEscalatedWorkspaces:
        failOpenScope === "global"
          ? []
          : expandReverseWorkspaceDeps(e2eFailOpenWorkspaces, topology.reverseWorkspaceDeps).filter(
              (ws) => !escalatedWorkspaces.includes(ws),
            ),
    }

    // 6. Reverse BFS on CSR per channel
    const valueReach = csr.reverseBfs([...dirtyValueSeeds], VALUE_EDGE_MASK)
    const styleReach = csr.reverseBfs(
      [...dirtyStyleSeeds],
      STYLE_EDGE_MASK,
      undefined,
      (srcSymId, _dstSymId, edgeCode) => {
        if (edgeCode !== EDGE_KIND_CODE.value) return true
        const srcFile = fileById.get(csr.symbolToFile[srcSymId]!)
        if (!srcFile) return false
        return (
          srcFile.kind === "vue" ||
          srcFile.kind === "css" ||
          srcFile.kind === "test_component" ||
          srcFile.kind === "test_e2e"
        )
      },
    )
    const typeReach = csr.reverseBfs([...dirtyTypeSeeds, ...dirtyValueSeeds], TYPE_EDGE_MASK)

    // Collect candidate file sets & provenance
    const impactedFileIds = new Set<number>()
    const styleOnlyFileIds = new Set<number>()
    const typecheckFilesSet = new Set<string>(selfTriggeredTypecheck)
    const candidateUnitFiles = new Map<number, number>() // fileId -> representative symId
    const candidateCompFiles = new Map<number, number>()

    // Track which files are reached ONLY via api_route edges (important for E2E mocked API precision)
    const nonApiFileIds = new Set<number>()
    const nonApiReach = csr.reverseBfs(
      [...dirtyValueSeeds],
      makeEdgeMask(["value", "side_effect", "template_component", "nuxt_auto_import", "reexport"]),
    )
    for (const symId of nonApiReach.visitedSymbols.keys()) {
      nonApiFileIds.add(csr.symbolToFile[symId]!)
    }
    for (const symId of styleReach.visitedSymbols.keys()) {
      nonApiFileIds.add(csr.symbolToFile[symId]!)
    }

    for (const [symId] of valueReach.visitedSymbols) {
      const fid = csr.symbolToFile[symId]!
      const f = fileById.get(fid)
      if (!f) continue
      impactedFileIds.add(fid)
      if (f.kind === "test_unit" && !candidateUnitFiles.has(fid)) {
        candidateUnitFiles.set(fid, symId)
        provenance.set(f.path, reconstructChain(symId, valueReach.visitedSymbols, symMap, csr))
      } else if (f.kind === "test_component" && !candidateCompFiles.has(fid)) {
        candidateCompFiles.set(fid, symId)
        provenance.set(f.path, reconstructChain(symId, valueReach.visitedSymbols, symMap, csr))
      }
    }

    const valueReachedFileIds = new Set(impactedFileIds)

    for (const [symId] of styleReach.visitedSymbols) {
      const fid = csr.symbolToFile[symId]!
      const f = fileById.get(fid)
      if (!f) continue
      if (!impactedFileIds.has(fid)) styleOnlyFileIds.add(fid)
      impactedFileIds.add(fid)
      if (f.kind === "test_component" && !candidateCompFiles.has(fid)) {
        candidateCompFiles.set(fid, symId)
        provenance.set(f.path, reconstructChain(symId, styleReach.visitedSymbols, symMap, csr))
      }
    }

    for (const [symId] of typeReach.visitedSymbols) {
      const fid = csr.symbolToFile[symId]!
      const f = fileById.get(fid)
      if (!f) continue
      typecheckFilesSet.add(f.path)
      if (!provenance.has(f.path)) {
        provenance.set(f.path, reconstructChain(symId, typeReach.visitedSymbols, symMap, csr))
      }
    }

    // 7. Transitive Mock Boundary Verification
    const testMocks = store.getTestMocks()
    let fwdAdj: Map<number, Array<{ dstSymbolId: number; edgeKindCode: number }>> | null = null

    const isReachableWithoutMocks = (
      testFileId: number,
      dirtySet: Set<number>,
      allowedMask: Uint8Array,
    ): boolean => {
      const mockedFiles = testMocks.get(testFileId)
      if (!mockedFiles || mockedFiles.size === 0) return true
      if (!fwdAdj) fwdAdj = store.getForwardAdjacency()

      const startSyms = symsByFileId.get(testFileId) ?? []
      const visited = new Set<number>()
      const queue: number[] = []
      for (const s of startSyms) {
        visited.add(s.id)
        queue.push(s.id)
      }
      while (queue.length > 0) {
        const curr = queue.shift()!
        if (dirtySet.has(curr)) return true
        for (const edge of fwdAdj.get(curr) ?? []) {
          if (!allowedMask[edge.edgeKindCode]) continue
          const dstFid = csr.symbolToFile[edge.dstSymbolId]!
          if (mockedFiles.has(dstFid)) continue
          if (!visited.has(edge.dstSymbolId)) {
            visited.add(edge.dstSymbolId)
            queue.push(edge.dstSymbolId)
          }
        }
      }
      return false
    }

    const unitTests = new Set<string>()
    const componentTests = new Set<string>()
    for (const selfTest of selfTriggeredTests) {
      const f = fileByPath.get(selfTest)
      if (f?.kind === "test_component") componentTests.add(selfTest)
      else unitTests.add(selfTest)
    }

    for (const [fid] of candidateUnitFiles) {
      const f = fileById.get(fid)!
      if (isReachableWithoutMocks(fid, dirtyValueSeeds, VALUE_EDGE_MASK)) {
        unitTests.add(f.path)
      } else {
        provenance.delete(f.path)
      }
    }

    const combinedDirtyForComp = new Set<number>([...dirtyValueSeeds, ...dirtyStyleSeeds])
    for (const [fid] of candidateCompFiles) {
      const f = fileById.get(fid)!
      const allowed = styleOnlyFileIds.has(fid) ? STYLE_EDGE_MASK : VALUE_EDGE_MASK
      if (isReachableWithoutMocks(fid, combinedDirtyForComp, allowed)) {
        componentTests.add(f.path)
      } else {
        provenance.delete(f.path)
      }
    }

    // 8. Collect impacted modules, components, pages, routes, workspaces
    const modules = new Set<string>()
    const components = new Set<string>()
    const pages = new Set<string>()
    const impactedWorkspaces = new Set<string>()
    const typecheckWorkspaces = new Set<string>()

    for (const p of typecheckFilesSet) {
      const f = fileByPath.get(p)
      if (f && f.workspace !== ".") typecheckWorkspaces.add(f.workspace)
    }

    for (const fid of impactedFileIds) {
      const f = fileById.get(fid)
      if (!f) continue
      if (f.workspace !== ".") impactedWorkspaces.add(f.workspace)
      if (f.kind === "source" || f.kind === "css") modules.add(f.path)
      else if (f.kind === "vue") {
        if (/\/pages\//.test(f.path)) pages.add(f.path)
        else components.add(f.path)
      }
    }

    // Dynamic V8/runtime coverage overlay (union only on runtime/value-impacted files)
    if (dirtyValueSeeds.size > 0) {
      const runtimeImpactedPaths = new Set<string>()
      for (const s of dirtySeedsMeta) {
        if (s.channel === "value" || s.channel === "lifecycle") runtimeImpactedPaths.add(s.file)
      }
      for (const [symId] of valueReach.visitedSymbols) {
        const f = fileById.get(csr.symbolToFile[symId]!)
        if (f && (f.kind === "source" || f.kind === "vue")) runtimeImpactedPaths.add(f.path)
      }
      for (const hit of store.getDynamicTestsForTargets([...runtimeImpactedPaths])) {
        const tf = fileByPath.get(hit.testFile)
        if (!tf) continue
        if (tf.kind === "test_component") componentTests.add(hit.testFile)
        else if (tf.kind === "test_unit") unitTests.add(hit.testFile)
        if (!provenance.has(hit.testFile)) {
          provenance.set(hit.testFile, [
            {
              fromFile: hit.targetFile,
              fromSymbol: "__runtime_coverage__",
              edgeKind: "dynamic_coverage",
              toFile: hit.testFile,
              toSymbol: "__module_init__",
            },
          ])
        }
      }
    }

    const allRoutes = store.getRoutes()
    const impactedRoutes = new Set<string>()
    const impactedApiRoutesByWs = new Map<string, Set<string>>()
    const routeMinDistByWs = new Map<string, Map<string, number>>()

    for (const rt of allRoutes) {
      if (impactedFileIds.has(rt.fileId)) {
        impactedRoutes.add(rt.routePattern)
        if (rt.kind === "api") {
          if (!impactedApiRoutesByWs.has(rt.workspace))
            impactedApiRoutesByWs.set(rt.workspace, new Set())
          impactedApiRoutesByWs.get(rt.workspace)!.add(rt.routePattern)
        }

        // Compute min graph hop distance from dirty seeds to this route's file
        let minDist = Infinity
        for (const s of symsByFileId.get(rt.fileId) ?? []) {
          const vr = valueReach.visitedSymbols.get(s.id)
          if (vr && vr.distance < minDist) minDist = vr.distance
          const sr = styleReach.visitedSymbols.get(s.id)
          if (sr && sr.distance < minDist) minDist = sr.distance
        }
        if (minDist < Infinity) {
          if (!routeMinDistByWs.has(rt.workspace)) routeMinDistByWs.set(rt.workspace, new Map())
          routeMinDistByWs.get(rt.workspace)!.set(rt.routePattern, minDist)
        }
      }
    }

    // Apply Fail-Open escalation to deterministic outputs (never reducing existing hits!)
    if (failOpenScope === "global") {
      for (const f of allFiles) {
        if (f.workspace !== ".") {
          impactedWorkspaces.add(f.workspace)
          typecheckWorkspaces.add(f.workspace)
        }
        if (f.kind === "test_unit") {
          unitTests.add(f.path)
          if (!provenance.has(f.path)) {
            provenance.set(f.path, [
              {
                fromFile: failOpenReasons[0]?.file ?? ".",
                fromSymbol: "__fail_open__",
                edgeKind: "fail_open",
                toFile: f.path,
                toSymbol: "__all__",
              },
            ])
          }
        } else if (f.kind === "test_component") {
          componentTests.add(f.path)
          if (!provenance.has(f.path)) {
            provenance.set(f.path, [
              {
                fromFile: failOpenReasons[0]?.file ?? ".",
                fromSymbol: "__fail_open__",
                edgeKind: "fail_open",
                toFile: f.path,
                toSymbol: "__all__",
              },
            ])
          }
        }
      }
      for (const rt of allRoutes) impactedRoutes.add(rt.routePattern)
    } else if (failOpenScope === "scoped") {
      const escSet = new Set(escalatedWorkspaces)
      for (const w of escalatedWorkspaces) {
        impactedWorkspaces.add(w)
        typecheckWorkspaces.add(w)
      }
      for (const f of allFiles) {
        if (!escSet.has(f.workspace)) continue
        const reason =
          failOpenReasons.find((r) => r.workspace === f.workspace) ?? failOpenReasons[0]
        if (f.kind === "test_unit") {
          unitTests.add(f.path)
          if (!provenance.has(f.path)) {
            provenance.set(f.path, [
              {
                fromFile: reason?.file ?? f.workspace,
                fromSymbol: "__fail_open__",
                edgeKind: "fail_open",
                toFile: f.path,
                toSymbol: "__all__",
              },
            ])
          }
        } else if (f.kind === "test_component") {
          componentTests.add(f.path)
          if (!provenance.has(f.path)) {
            provenance.set(f.path, [
              {
                fromFile: reason?.file ?? f.workspace,
                fromSymbol: "__fail_open__",
                edgeKind: "fail_open",
                toFile: f.path,
                toSymbol: "__all__",
              },
            ])
          }
        }
      }
      for (const rt of allRoutes) {
        if (escSet.has(rt.workspace)) impactedRoutes.add(rt.routePattern)
      }
    }

    const analyzeMs = performance.now() - tAnalyze0

    // 9. Hybrid Decision Layer (GBDT) for Playwright E2E
    const tE2e0 = performance.now()
    const mustRunThresh = options.e2eMustRunThreshold ?? config.e2eMustRunThreshold
    const highThresh = options.e2eHighThreshold ?? config.e2eHighThreshold
    const scorer = E2eScorer.loadOrCreate(dbDir)
    const e2eSpecs = store.getE2eSpecs()
    const e2eResults: E2EScoreResult[] = []

    const hasAnyRuntimeOrStyleImpact =
      dirtyValueSeeds.size > 0 ||
      dirtyStyleSeeds.size > 0 ||
      failOpenScope !== "none" ||
      failOpen.e2eEscalatedWorkspaces.length > 0
    const styleOnlyChange =
      dirtyValueSeeds.size === 0 && dirtyStyleSeeds.size > 0 && failOpenScope === "none" ? 1 : 0

    // Precompute app-level metrics
    const storesByWs = new Map<string, number>()
    const compsByWs = new Map<string, number>()
    // Workspaces with application code, not only tests, in the blast radius.
    const runtimeTouchedWs = new Set<string>()
    for (const fid of impactedFileIds) {
      const f = fileById.get(fid)
      if (!f) continue
      if (/\/stores\//.test(f.path))
        storesByWs.set(f.workspace, (storesByWs.get(f.workspace) ?? 0) + 1)
      if (f.kind === "vue") compsByWs.set(f.workspace, (compsByWs.get(f.workspace) ?? 0) + 1)
      if (f.kind === "source" || f.kind === "vue" || f.kind === "css")
        runtimeTouchedWs.add(f.workspace)
    }
    const changedTokens = new Set<string>()
    for (const p of [...changedRelPaths, ...modules, ...components, ...pages]) {
      for (const tok of p.toLowerCase().split(/[^a-z0-9]+/)) {
        if (
          tok.length >= 3 &&
          !["apps", "packages", "src", "app", "components", "pages", "index", "vue", "ts"].includes(
            tok,
          )
        ) {
          changedTokens.add(tok)
        }
      }
    }

    const escSet = new Set([...escalatedWorkspaces, ...failOpen.e2eEscalatedWorkspaces])
    const navigate = createE2eNavigator(absRoot, fileById, importTargets)
    const shell = collectShellImpact(
      absRoot,
      [...impactedFileIds].flatMap((id) => fileById.get(id) ?? []),
      allRoutes,
      (ws) => expandReverseWorkspaceDeps(new Set([ws]), topology.reverseWorkspaceDeps),
    )
    const impactedPageFiles = withNestedPages(
      new Set([...impactedFileIds, ...shell.pages]),
      allRoutes,
    )
    const nonApiPageFiles = withNestedPages(new Set([...nonApiFileIds, ...shell.pages]), allRoutes)

    for (const spec of e2eSpecs) {
      if (!hasAnyRuntimeOrStyleImpact) {
        const emptyVec: E2EFeatureVector = {
          directRouteMatch: 0,
          apiRouteLiveMatch: 0,
          apiRouteMockedOnly: 0,
          minGraphDistance: 0,
          impactedPublicSymbolCount: 0,
          impactedStoreCount: 0,
          impactedSharedLayoutOrMiddleware: 0,
          impactedComponentCount: 0,
          styleOnlyChange: 0,
          tagDomainOverlap: 0,
          sameApp: 0,
          historicalCoFailureRate: 0,
        }
        e2eResults.push({
          specPath: spec.filePath,
          workspace: spec.workspace,
          probability: 0,
          tier: "low-priority",
          features: emptyVec,
          contributions: { ...emptyVec },
          baseScore: 0,
          matchedRoutes: [],
        })
        continue
      }

      // If fail-open covers this spec's app -> force must-run
      if (failOpenScope === "global" || escSet.has(spec.workspace)) {
        const foVec: E2EFeatureVector = {
          directRouteMatch: 1,
          apiRouteLiveMatch: 0,
          apiRouteMockedOnly: 0,
          minGraphDistance: 1,
          impactedPublicSymbolCount: 1,
          impactedStoreCount: 0,
          impactedSharedLayoutOrMiddleware: 1,
          impactedComponentCount: 0,
          styleOnlyChange: 0,
          tagDomainOverlap: 0,
          sameApp: 1,
          historicalCoFailureRate: 0,
        }
        const scored = scorer.scoreSpec(
          spec.filePath,
          spec.workspace,
          foVec,
          ["*"],
          mustRunThresh,
          highThresh,
        )
        scored.probability = 1
        scored.tier = "must-run"
        e2eResults.push(scored)
        continue
      }

      // Check direct self-edit of the E2E spec itself
      const specModifiedItself =
        changedRelPaths.includes(spec.filePath) || valueReachedFileIds.has(spec.fileId)

      const nav = navigate(spec.fileId)
      const wsRoutes = allRoutes.filter((rt) => rt.workspace === spec.workspace)
      const shellServer = shell.server.has(spec.workspace)
      const shellRender = shellServer || shell.render.has(spec.workspace)
      // A path no known page or handler serves may still be rendered by code outside the route table.
      const unresolved =
        nav.unresolved ||
        nav.routes.length + spec.visitedRoutes.length === 0 ||
        nav.routes.some((v) => !wsRoutes.some((rt) => visitedRouteMatches(v, rt.routePattern)))
      const liveRequests = nav.routes.filter((v) => v.startsWith("/api"))
      const wsApiRoutes = impactedApiRoutesByWs.get(spec.workspace) ?? new Set<string>()
      const matchedRoutes: string[] = []

      let directFrontendRouteHit = specModifiedItself ? 1 : 0
      let apiRouteLiveMatch = 0
      let apiRouteMockedOnly = 0
      let bestMinDist = specModifiedItself ? 0 : Infinity

      // Which impacted API routes are mocked by this spec?
      const mockedImpactedApis = new Set<string>()
      for (const apiPat of wsApiRoutes) {
        // Requests a spec sends itself never pass through its page mocks.
        if (liveRequests.some((v) => visitedRouteMatches(v, apiPat))) {
          apiRouteLiveMatch = 1
          matchedRoutes.push(apiPat)
          continue
        }
        const isMocked = spec.mockedApiRoutes.some(
          (m) => matchRoutePattern(apiPat, m) || matchRoutePattern(m, apiPat),
        )
        if (isMocked) {
          mockedImpactedApis.add(apiPat)
        } else {
          // Check if spec explicitly calls it live OR visits a page in this app that depends on this API route
          const liveHit = spec.liveApiRoutes.some(
            (l) => matchRoutePattern(apiPat, l) || matchRoutePattern(l, apiPat),
          )
          if (liveHit) {
            apiRouteLiveMatch = 1
            matchedRoutes.push(apiPat)
          }
        }
      }

      if (shellServer && liveRequests.length > 0) apiRouteLiveMatch = 1

      for (const visited of new Set([...spec.visitedRoutes, ...nav.routes, ...nav.mentioned])) {
        for (const pageRt of wsRoutes) {
          if (pageRt.kind !== "page") continue
          if (!visitedRouteMatches(visited, pageRt.routePattern)) continue
          if (!shellRender && !impactedPageFiles.has(pageRt.fileId)) continue

          // Check whether this page was reached via non-API paths or ONLY via a mocked API route
          const reachedNonApi = shellRender || nonApiPageFiles.has(pageRt.fileId)
          if (reachedNonApi) {
            directFrontendRouteHit = 1
            matchedRoutes.push(pageRt.routePattern)
            const d = routeMinDistByWs.get(spec.workspace)?.get(pageRt.routePattern)
            if (d !== undefined && d < bestMinDist) bestMinDist = d
          } else if (mockedImpactedApis.size < wsApiRoutes.size || wsApiRoutes.size === 0) {
            // At least one of the impacted APIs is not mocked, and it may be the one this page calls
            apiRouteLiveMatch = 1
            matchedRoutes.push(pageRt.routePattern)
            const d = routeMinDistByWs.get(spec.workspace)?.get(pageRt.routePattern)
            if (d !== undefined && d < bestMinDist) bestMinDist = d
          } else {
            // Page was only impacted through an API route that this spec explicitly mocks!
            apiRouteMockedOnly = 1
          }
        }
      }

      if (mockedImpactedApis.size > 0 && apiRouteLiveMatch === 0 && directFrontendRouteHit === 0) {
        apiRouteMockedOnly = 1
      }
      if (apiRouteLiveMatch === 1 && bestMinDist === Infinity) bestMinDist = 1

      // Tag/domain overlap
      let overlapCount = 0
      for (const tag of spec.tags) {
        if (changedTokens.has(tag)) overlapCount++
      }
      const tagDomainOverlap =
        spec.tags.length > 0 ? Math.min(1, overlapCount / Math.max(2, spec.tags.length / 2)) : 0

      const sameApp =
        impactedWorkspaces.has(spec.workspace) ||
        changedRelPaths.some((p) => p.startsWith(spec.workspace + "/"))
          ? 1
          : 0

      const coFailRate = store.getCoFailureRate(changedRelPaths, spec.filePath)

      const features: E2EFeatureVector = {
        directRouteMatch: directFrontendRouteHit,
        apiRouteLiveMatch,
        apiRouteMockedOnly,
        minGraphDistance: bestMinDist < Infinity ? +(1 / (1 + bestMinDist)).toFixed(4) : 0,
        impactedPublicSymbolCount: Math.min(1, dirtyValueSeeds.size / 10),
        impactedStoreCount: Math.min(1, (storesByWs.get(spec.workspace) ?? 0) / 4),
        impactedSharedLayoutOrMiddleware: shellRender && directFrontendRouteHit ? 1 : 0,
        impactedComponentCount: Math.min(1, (compsByWs.get(spec.workspace) ?? 0) / 8),
        styleOnlyChange,
        tagDomainOverlap: +tagDomainOverlap.toFixed(4),
        sameApp,
        historicalCoFailureRate: +coFailRate.toFixed(4),
      }

      const scored = scorer.scoreSpec(
        spec.filePath,
        spec.workspace,
        features,
        [...new Set(matchedRoutes)],
        mustRunThresh,
        highThresh,
      )
      if (unresolved && (shellRender || runtimeTouchedWs.has(spec.workspace))) {
        scored.probability = 1
        scored.tier = "must-run"
        if (scored.matchedRoutes.length === 0) scored.matchedRoutes.push("(unresolved)")
      }
      e2eResults.push(scored)
    }

    for (const r of e2eResults) {
      if (contentForcedE2e.has(r.specPath)) {
        r.tier = "must-run"
        r.probability = Math.max(r.probability, 1)
      }
    }
    e2eResults.sort((a, b) => b.probability - a.probability || a.specPath.localeCompare(b.specPath))
    const e2eMs = performance.now() - tE2e0

    return {
      baseRef: diffRes.baseRef,
      headRef: diffRes.headRef,
      changedFiles: changedRelPaths.sort(),
      dirtySeeds: dirtySeedsMeta,
      failOpen,
      impacted: {
        modules: [...modules].sort(),
        components: [...components].sort(),
        pages: [...pages].sort(),
        routes: [...impactedRoutes].sort(),
        unitTests: [...unitTests].sort(),
        componentTests: [...componentTests].sort(),
        typecheckFiles: [...typecheckFilesSet].sort(),
        typecheckWorkspaces: [...typecheckWorkspaces].sort(),
        workspaces: [...impactedWorkspaces].sort(),
      },
      e2e: e2eResults,
      timingsMs: {
        diffMs: +diffMs.toFixed(2),
        syncMs: +syncMs.toFixed(2),
        csrMs: +csrMs.toFixed(2),
        analyzeMs: +analyzeMs.toFixed(2),
        e2eMs: +e2eMs.toFixed(2),
        totalMs: +(performance.now() - tStart).toFixed(2),
      },
      provenance,
    }
  } finally {
    store.close()
  }
}
