import { existsSync, mkdirSync, realpathSync, rmSync, statSync } from "node:fs"
import path from "node:path"
import { DatabaseSync } from "node:sqlite"
import { resolveCommit } from "../git/diff.js"
import { contentRefPatterns } from "../parser/content-refs.js"
import type { ExtractedFileFacts } from "../parser/extract.js"
import { parseFilesParallel, parseFilesSync } from "../parser/worker-pool.js"
import { ModuleResolver } from "../resolver/module-resolver.js"
import {
  EDGE_KIND_CODE,
  type AutoImportEntry,
  type EdgeKind,
  type FileKind,
  type FileRecord,
  type RouteEntry,
  type SymbolRecord,
  type WorkspaceInfo,
} from "../types.js"
import type { DiscoveredFile, RepoTopology } from "../workspace/discovery.js"
import { CsrGraph, type CsrEdgeInput } from "./csr.js"

export const GRAPH_SCHEMA_VERSION = "6"

function matchApiRoutePattern(callRoute: string, definedPattern: string): boolean {
  if (callRoute === definedPattern) return true
  const callParts = callRoute.split("/").filter(Boolean)
  const defParts = definedPattern.split("/").filter(Boolean)
  if (callParts.length !== defParts.length) {
    // Allow catch-all :param*
    const lastDef = defParts[defParts.length - 1]
    if (!lastDef?.endsWith("*")) return false
  }
  for (let i = 0; i < defParts.length; i++) {
    const dp = defParts[i]!
    const cp = callParts[i]
    if (!cp) return false
    if (dp.endsWith("*")) return true
    if (dp.startsWith(":")) continue
    if (cp.startsWith(":")) continue
    if (dp !== cp) return false
  }
  return callParts.length === defParts.length
}

export class GraphStore {
  readonly dbDir: string
  readonly dbPath: string
  readonly csrPath: string
  readonly db: DatabaseSync

  constructor(dbDir: string) {
    this.dbDir = path.resolve(dbDir)
    mkdirSync(this.dbDir, { recursive: true })
    this.dbPath = path.join(this.dbDir, "graph.db")
    this.csrPath = path.join(this.dbDir, "graph.csr.bin")
    this.db = new DatabaseSync(this.dbPath)
    this.initSchema()
    if (this.getMeta("schema_version") !== GRAPH_SCHEMA_VERSION) {
      // Facts extracted by an older schema are incomplete; drop them so the next sync reparses all.
      // Generation 0 tells callers the graph was never built, so they run a full build.
      this.db.exec("DELETE FROM files")
      this.db.exec(
        "DELETE FROM meta WHERE key IN ('db_generation', 'graph_head_sha', 'topology_cache_json')",
      )
      rmSync(this.csrPath, { force: true })
      this.setMeta("schema_version", GRAPH_SCHEMA_VERSION)
    }
  }

  private initSchema(): void {
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;

      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS workspaces (
        name TEXT PRIMARY KEY,
        package_name TEXT NOT NULL,
        root_dir TEXT NOT NULL,
        kind TEXT NOT NULL,
        is_nuxt INTEGER NOT NULL,
        nuxt_extends_json TEXT NOT NULL,
        dependencies_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS files (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        path TEXT UNIQUE NOT NULL,
        workspace TEXT NOT NULL,
        content_hash TEXT NOT NULL,
        mtime_ms REAL NOT NULL,
        size INTEGER NOT NULL,
        kind TEXT NOT NULL,
        parse_status TEXT NOT NULL,
        has_dynamic_import INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS symbols (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        kind TEXT NOT NULL,
        value_hash TEXT NOT NULL,
        type_hash TEXT NOT NULL,
        style_hash TEXT NOT NULL,
        is_exported INTEGER NOT NULL,
        UNIQUE(file_id, name)
      );

      CREATE TABLE IF NOT EXISTS edges (
        src_symbol_id INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
        dst_symbol_id INTEGER NOT NULL REFERENCES symbols(id) ON DELETE CASCADE,
        edge_kind INTEGER NOT NULL,
        PRIMARY KEY (src_symbol_id, dst_symbol_id, edge_kind)
      );

      CREATE TABLE IF NOT EXISTS raw_imports (
        src_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        src_symbol TEXT NOT NULL,
        target_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        imported_name TEXT NOT NULL,
        edge_kind INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS raw_reexports (
        src_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        target_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        import_name TEXT NOT NULL,
        export_name TEXT NOT NULL,
        is_type INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS test_mocks (
        test_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        mocked_file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        is_partial INTEGER NOT NULL,
        PRIMARY KEY (test_file_id, mocked_file_id)
      );

      CREATE TABLE IF NOT EXISTS routes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        route_pattern TEXT NOT NULL,
        kind TEXT NOT NULL,
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        http_method TEXT NOT NULL,
        workspace TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS e2e_specs (
        file_id INTEGER PRIMARY KEY REFERENCES files(id) ON DELETE CASCADE,
        visited_routes_json TEXT NOT NULL,
        live_api_routes_json TEXT NOT NULL,
        mocked_api_routes_json TEXT NOT NULL,
        tags_json TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS co_failures (
        changed_path TEXT NOT NULL,
        e2e_spec_path TEXT NOT NULL,
        fail_count INTEGER NOT NULL DEFAULT 0,
        total_runs INTEGER NOT NULL DEFAULT 0,
        last_seen_ts INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (changed_path, e2e_spec_path)
      );

      CREATE TABLE IF NOT EXISTS dynamic_edges (
        test_file_path TEXT NOT NULL,
        target_file_path TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'coverage',
        PRIMARY KEY (test_file_path, target_file_path)
      );

      CREATE TABLE IF NOT EXISTS content_refs (
        file_id INTEGER NOT NULL REFERENCES files(id) ON DELETE CASCADE,
        pattern TEXT NOT NULL,
        PRIMARY KEY (file_id, pattern)
      );

      CREATE INDEX IF NOT EXISTS idx_symbols_file ON symbols(file_id);
      CREATE INDEX IF NOT EXISTS idx_edges_dst ON edges(dst_symbol_id);
      CREATE INDEX IF NOT EXISTS idx_raw_imports_target ON raw_imports(target_file_id);
      CREATE INDEX IF NOT EXISTS idx_raw_reexports_target ON raw_reexports(target_file_id);
      CREATE INDEX IF NOT EXISTS idx_routes_file ON routes(file_id);
      CREATE INDEX IF NOT EXISTS idx_dynamic_edges_target ON dynamic_edges(target_file_path);
    `)
  }

  getGeneration(): number {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = 'db_generation'").get() as
      { value: string } | undefined
    return row ? Number(row.value) : 0
  }

  private bumpGeneration(): number {
    const next = this.getGeneration() + 1
    this.db
      .prepare("INSERT OR REPLACE INTO meta(key, value) VALUES ('db_generation', ?)")
      .run(String(next))
    return next
  }

  /** The commit whose working tree the graph was last synced from; null outside git. */
  getGraphHead(): string | null {
    return this.getMeta("graph_head_sha")
  }

  /** The config settings the stored files were classified with. */
  getClassification(): string | null {
    return this.getMeta("classification")
  }

  private recordGraphHead(topology: RepoTopology): void {
    const sha = resolveCommit(topology.repoRoot, "HEAD")
    if (sha) this.setMeta("graph_head_sha", sha)
    if (topology.classification) this.setMeta("classification", topology.classification)
  }

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as
      { value: string } | undefined
    return row ? row.value : null
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)").run(key, value)
  }

  close(): void {
    this.db.close()
  }

  /**
   * Full build or incremental sync against discovered repo topology.
   * When `hintChangedPaths` is provided, only those paths (plus new/deleted) are checked/re-parsed,
   * avoiding full-tree disk reads during warm runs.
   */
  syncTopology(
    topology: RepoTopology,
    options?: { hintChangedPaths?: string[]; forceFull?: boolean },
  ): { reparsedCount: number; deletedCount: number; generation: number } {
    const plan = this.prepareSyncPlan(topology, options)
    if (!plan) {
      this.recordGraphHead(topology)
      return {
        reparsedCount: 0,
        deletedCount: 0,
        generation: this.getGeneration(),
      }
    }
    const rawParsed = parseFilesSync(
      plan.toParse,
      topology.nuxtAutoImports,
      topology.nitroAutoImports,
    )
    const res = this.commitSyncPlan(topology, plan, rawParsed, options)
    this.recordGraphHead(topology)
    return res
  }

  async syncTopologyAsync(
    topology: RepoTopology,
    options?: { hintChangedPaths?: string[]; forceFull?: boolean },
  ): Promise<{
    reparsedCount: number
    deletedCount: number
    generation: number
  }> {
    const plan = this.prepareSyncPlan(topology, options)
    if (!plan) {
      this.recordGraphHead(topology)
      return {
        reparsedCount: 0,
        deletedCount: 0,
        generation: this.getGeneration(),
      }
    }
    const rawParsed = await parseFilesParallel(
      plan.toParse,
      topology.nuxtAutoImports,
      topology.nitroAutoImports,
    )
    const res = this.commitSyncPlan(topology, plan, rawParsed, options)
    this.recordGraphHead(topology)
    return res
  }

  private prepareSyncPlan(
    topology: RepoTopology,
    options?: { hintChangedPaths?: string[]; forceFull?: boolean },
  ) {
    const existingRows = this.db
      .prepare(
        "SELECT id, path, workspace, content_hash, mtime_ms, size, kind, parse_status, has_dynamic_import FROM files",
      )
      .all() as Array<{
      id: number
      path: string
      workspace: string
      content_hash: string
      mtime_ms: number
      size: number
      kind: string
      parse_status: string
      has_dynamic_import: number
    }>
    const existingByPath = new Map<string, (typeof existingRows)[number]>()
    for (const r of existingRows) existingByPath.set(r.path, r)

    const deletedPaths: string[] = []
    for (const r of existingRows) {
      if (!topology.fileMap.has(r.path)) deletedPaths.push(r.path)
    }

    const hintSet = options?.hintChangedPaths ? new Set(options.hintChangedPaths) : null
    const toParse: DiscoveredFile[] = []

    if (options?.forceFull || existingRows.length === 0) {
      toParse.push(...topology.files)
    } else if (hintSet) {
      for (const rel of hintSet) {
        const df = topology.fileMap.get(rel)
        if (df) toParse.push(df)
      }
      for (const df of topology.files) {
        const known = existingByPath.get(df.relPath)
        if (known?.kind !== df.kind && !hintSet.has(df.relPath)) {
          toParse.push(df)
        }
      }
    } else {
      for (const df of topology.files) {
        const ex = existingByPath.get(df.relPath)
        if (!ex || ex.mtime_ms !== df.mtimeMs || ex.size !== df.size || ex.kind !== df.kind) {
          toParse.push(df)
        }
      }
    }

    if (toParse.length === 0 && deletedPaths.length === 0 && existingRows.length > 0) {
      return null
    }

    return { existingRows, existingByPath, deletedPaths, toParse }
  }

  private commitSyncPlan(
    topology: RepoTopology,
    plan: NonNullable<ReturnType<GraphStore["prepareSyncPlan"]>>,
    rawParsed: Array<{
      relPath: string
      contentHash: string
      facts: ExtractedFileFacts
    }>,
    options?: { hintChangedPaths?: string[]; forceFull?: boolean },
  ): { reparsedCount: number; deletedCount: number; generation: number } {
    const resolver = new ModuleResolver(topology)
    const { existingRows, existingByPath, deletedPaths } = plan
    const parsedList: Array<{
      file: DiscoveredFile
      contentHash: string
      facts: ExtractedFileFacts
    }> = []
    const mtimeUpdates: Array<{ id: number; mtimeMs: number; size: number }> = []

    for (const item of rawParsed) {
      const df = topology.fileMap.get(item.relPath)
      if (!df) continue
      const ex = existingByPath.get(df.relPath)
      if (
        !options?.forceFull &&
        ex &&
        ex.content_hash === item.contentHash &&
        ex.kind === df.kind
      ) {
        mtimeUpdates.push({ id: ex.id, mtimeMs: df.mtimeMs, size: df.size })
      } else {
        parsedList.push({
          file: df,
          contentHash: item.contentHash,
          facts: item.facts,
        })
      }
    }

    if (parsedList.length === 0 && deletedPaths.length === 0 && existingRows.length > 0) {
      if (mtimeUpdates.length > 0) {
        const upd = this.db.prepare("UPDATE files SET mtime_ms = ?, size = ? WHERE id = ?")
        this.db.exec("BEGIN")
        for (const u of mtimeUpdates) upd.run(u.mtimeMs, u.size, u.id)
        this.db.exec("COMMIT")
      }
      return {
        reparsedCount: 0,
        deletedCount: 0,
        generation: this.getGeneration(),
      }
    }

    this.db.exec("BEGIN")
    try {
      this.setMeta("root_path", topology.repoRoot)

      // Update workspaces table
      this.db.exec("DELETE FROM workspaces")
      const insWs = this.db.prepare(
        "INSERT INTO workspaces(name, package_name, root_dir, kind, is_nuxt, nuxt_extends_json, dependencies_json) VALUES (?, ?, ?, ?, ?, ?, ?)",
      )
      for (const ws of topology.workspaces.values()) {
        insWs.run(
          ws.name,
          ws.packageName,
          ws.rootDir,
          ws.kind,
          ws.isNuxt ? 1 : 0,
          JSON.stringify(ws.nuxtExtends),
          JSON.stringify(ws.dependencies),
        )
      }

      // Delete removed files
      const delFileStmt = this.db.prepare("DELETE FROM files WHERE path = ?")
      for (const dp of deletedPaths) {
        delFileStmt.run(dp)
      }

      // Upsert files and symbols
      const upsertFile = this.db.prepare(`
        INSERT INTO files(path, workspace, content_hash, mtime_ms, size, kind, parse_status, has_dynamic_import)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(path) DO UPDATE SET
          workspace = excluded.workspace,
          content_hash = excluded.content_hash,
          mtime_ms = excluded.mtime_ms,
          size = excluded.size,
          kind = excluded.kind,
          parse_status = excluded.parse_status,
          has_dynamic_import = excluded.has_dynamic_import
        RETURNING id
      `)

      const delRawImportsByFile = this.db.prepare("DELETE FROM raw_imports WHERE src_file_id = ?")
      const delRawReexportsByFile = this.db.prepare(
        "DELETE FROM raw_reexports WHERE src_file_id = ?",
      )
      const delMocksByFile = this.db.prepare("DELETE FROM test_mocks WHERE test_file_id = ?")
      const delE2eByFile = this.db.prepare("DELETE FROM e2e_specs WHERE file_id = ?")
      const delContentRefsByFile = this.db.prepare("DELETE FROM content_refs WHERE file_id = ?")
      const insContentRef = this.db.prepare(
        "INSERT OR IGNORE INTO content_refs(file_id, pattern) VALUES (?, ?)",
      )
      const insSymbol = this.db.prepare(`
        INSERT INTO symbols(file_id, name, kind, value_hash, type_hash, style_hash, is_exported)
        VALUES (?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(file_id, name) DO UPDATE SET
          kind = excluded.kind,
          value_hash = excluded.value_hash,
          type_hash = excluded.type_hash,
          style_hash = excluded.style_hash,
          is_exported = excluded.is_exported
        RETURNING id
      `)
      const insE2e = this.db.prepare(`
        INSERT OR REPLACE INTO e2e_specs(file_id, visited_routes_json, live_api_routes_json, mocked_api_routes_json, tags_json)
        VALUES (?, ?, ?, ?, ?)
      `)

      const dirtyFileIds = new Set<number>()
      const filePathToId = new Map<string, number>()
      for (const r of existingRows) {
        if (!deletedPaths.includes(r.path)) filePathToId.set(r.path, r.id)
      }

      const fileFactsById = new Map<number, { file: DiscoveredFile; facts: ExtractedFileFacts }>()

      for (const item of parsedList) {
        const row = upsertFile.get(
          item.file.relPath,
          item.file.workspace,
          item.contentHash,
          item.file.mtimeMs,
          item.file.size,
          item.file.kind,
          item.facts.parseStatus,
          item.facts.hasDynamicImport ? 1 : 0,
        ) as { id: number }
        const fileId = Number(row.id)
        filePathToId.set(item.file.relPath, fileId)
        dirtyFileIds.add(fileId)
        fileFactsById.set(fileId, { file: item.file, facts: item.facts })

        delRawImportsByFile.run(fileId)
        delRawReexportsByFile.run(fileId)
        delMocksByFile.run(fileId)
        delE2eByFile.run(fileId)
        delContentRefsByFile.run(fileId)
        const wsRoot = topology.workspaces.get(item.file.workspace)?.rootDir ?? "."
        for (const lit of item.facts.contentRefs ?? []) {
          for (const pattern of contentRefPatterns(
            lit,
            item.file.relPath,
            wsRoot,
            item.file.kind.startsWith("test_"),
          ))
            insContentRef.run(fileId, pattern)
        }

        // Upsert current symbols in-place to preserve symbol IDs for incoming edges
        const keepNames = new Set<string>()
        for (const sym of item.facts.symbols) {
          keepNames.add(sym.name)
          insSymbol.run(
            fileId,
            sym.name,
            sym.kind,
            sym.valueHash,
            sym.typeHash,
            sym.styleHash,
            sym.isExported ? 1 : 0,
          )
        }
        // Delete stale non-reexport symbols that no longer exist in this file
        const existingSyms = this.db
          .prepare("SELECT id, name, kind FROM symbols WHERE file_id = ?")
          .all(fileId) as Array<{ id: number; name: string; kind: string }>
        const delOneSym = this.db.prepare("DELETE FROM symbols WHERE id = ?")
        for (const es of existingSyms) {
          if (!keepNames.has(es.name) && es.kind !== "reexport") {
            delOneSym.run(es.id)
          }
        }
        // Delete stale intra-file edges for this file so they are cleanly rebuilt
        this.db
          .prepare(
            `DELETE FROM edges
             WHERE src_symbol_id IN (SELECT id FROM symbols WHERE file_id = ?)
               AND dst_symbol_id IN (SELECT id FROM symbols WHERE file_id = ?)`,
          )
          .run(fileId, fileId)

        if (item.facts.e2eMeta) {
          insE2e.run(
            fileId,
            JSON.stringify(item.facts.e2eMeta.visitedRoutes),
            JSON.stringify(item.facts.e2eMeta.liveApiRoutes),
            JSON.stringify(item.facts.e2eMeta.mockedApiRoutes),
            JSON.stringify(item.facts.e2eMeta.tags),
          )
        }
      }

      // Sync routes table
      this.db.exec("DELETE FROM routes")
      const insRoute = this.db.prepare(
        "INSERT INTO routes(route_pattern, kind, file_id, http_method, workspace) VALUES (?, ?, ?, ?, ?)",
      )
      for (const rt of topology.routes) {
        const fid = filePathToId.get(rt.filePath)
        if (fid) insRoute.run(rt.routePattern, rt.kind, fid, rt.httpMethod, rt.workspace)
      }

      // Insert raw_imports, raw_reexports, test_mocks, and intra-file edges for reparsed files
      const insRawImport = this.db.prepare(
        "INSERT INTO raw_imports(src_file_id, src_symbol, target_file_id, imported_name, edge_kind) VALUES (?, ?, ?, ?, ?)",
      )
      const insRawReexport = this.db.prepare(
        "INSERT INTO raw_reexports(src_file_id, target_file_id, import_name, export_name, is_type) VALUES (?, ?, ?, ?, ?)",
      )
      const insMock = this.db.prepare(
        "INSERT OR REPLACE INTO test_mocks(test_file_id, mocked_file_id, is_partial) VALUES (?, ?, ?)",
      )
      const insEdge = this.db.prepare(
        "INSERT OR IGNORE INTO edges(src_symbol_id, dst_symbol_id, edge_kind) VALUES (?, ?, ?)",
      )
      const symLookupStmt = this.db.prepare("SELECT id FROM symbols WHERE file_id = ? AND name = ?")
      const getSymId = (fileId: number, name: string): number | null => {
        const r = symLookupStmt.get(fileId, name) as { id: number } | undefined
        return r ? Number(r.id) : null
      }

      // Map CSS package entry points per workspace for theme CSS links
      const themeCssEntryByPkg = new Map<string, number>()
      for (const ws of topology.workspaces.values()) {
        if (ws.kind !== "package") continue
        const entryCss = ws.exportsMap["."]
        if (entryCss && entryCss.endsWith(".css")) {
          const cssRel = path.posix.normalize(path.posix.join(ws.rootDir, entryCss))
          const cssFid = filePathToId.get(cssRel)
          if (cssFid) themeCssEntryByPkg.set(ws.packageName, cssFid)
        }
      }

      // Index API routes per workspace for $fetch('/api/...') linking
      const apiRoutesByWs = new Map<string, Array<{ pattern: string; fileId: number }>>()
      for (const rt of topology.routes) {
        if (rt.kind !== "api") continue
        const fid = filePathToId.get(rt.filePath)
        if (!fid) continue
        if (!apiRoutesByWs.has(rt.workspace)) apiRoutesByWs.set(rt.workspace, [])
        apiRoutesByWs.get(rt.workspace)!.push({ pattern: rt.routePattern, fileId: fid })
      }

      // Also track files that already existed and might depend on reparsed files
      const dependentFileIds = new Set<number>(dirtyFileIds)
      if (!options?.forceFull && dirtyFileIds.size > 0 && dirtyFileIds.size < existingRows.length) {
        const placeholders = [...dirtyFileIds].map(() => "?").join(",")
        const revImporters = this.db
          .prepare(
            `SELECT DISTINCT src_file_id FROM raw_imports WHERE target_file_id IN (${placeholders})`,
          )
          .all(...dirtyFileIds) as Array<{ src_file_id: number }>
        for (const r of revImporters) dependentFileIds.add(Number(r.src_file_id))
        const revReexporters = this.db
          .prepare(
            `SELECT DISTINCT src_file_id FROM raw_reexports WHERE target_file_id IN (${placeholders})`,
          )
          .all(...dirtyFileIds) as Array<{ src_file_id: number }>
        for (const r of revReexporters) dependentFileIds.add(Number(r.src_file_id))
      }

      for (const [fileId, { file, facts }] of fileFactsById) {
        // Intra-file edges (including default -> named local)
        for (const intra of facts.intraEdges) {
          const fromId = getSymId(fileId, intra.fromSymbol)
          const toId = getSymId(fileId, intra.toSymbol)
          if (fromId && toId && fromId !== toId) {
            insEdge.run(fromId, toId, EDGE_KIND_CODE.value)
          }
        }

        // Standard imports -> raw_imports
        for (const imp of facts.imports) {
          const targetRel = resolver.resolve(file.relPath, file.workspace, imp.specifier)
          if (!targetRel) continue
          const targetId = filePathToId.get(targetRel)
          if (!targetId) continue

          if (imp.isSideEffectOnly) {
            const targetIsCss = targetRel.endsWith(".css") || targetRel.endsWith(".scss")
            const edgeCode = targetIsCss ? EDGE_KIND_CODE.style : EDGE_KIND_CODE.side_effect
            const dstName = targetIsCss ? "default" : "__module_init__"
            for (const srcSym of imp.usedBySymbols) {
              insRawImport.run(fileId, srcSym, targetId, dstName, edgeCode)
            }
            continue
          }

          const targetIsCss = targetRel.endsWith(".css") || targetRel.endsWith(".scss")
          const valueEdgeCode = targetIsCss
            ? EDGE_KIND_CODE.style
            : imp.edgeKindHint
              ? EDGE_KIND_CODE[imp.edgeKindHint]
              : EDGE_KIND_CODE.value

          for (const srcSym of imp.usedBySymbols) {
            insRawImport.run(fileId, srcSym, targetId, imp.importedName, valueEdgeCode)
            // Also register module_init side-effect dependency for runtime imports
            if (!targetIsCss) {
              insRawImport.run(
                fileId,
                srcSym,
                targetId,
                "__module_init__",
                EDGE_KIND_CODE.side_effect,
              )
            }
          }
          for (const srcSym of imp.usedInTypesBySymbols) {
            insRawImport.run(fileId, srcSym, targetId, imp.importedName, EDGE_KIND_CODE.type)
          }
        }

        // Reexports -> raw_reexports
        for (const re of facts.reexports) {
          const targetRel = resolver.resolve(file.relPath, file.workspace, re.specifier)
          if (!targetRel) continue
          const targetId = filePathToId.get(targetRel)
          if (!targetId) continue
          insRawReexport.run(fileId, targetId, re.importName, re.exportName, re.isTypeOnly ? 1 : 0)
        }

        // Nuxt auto-imports -> raw_imports
        for (const ai of facts.autoImportRefs) {
          const targetId = filePathToId.get(ai.entry.filePath)
          if (!targetId) continue
          insRawImport.run(
            fileId,
            ai.fromSymbol,
            targetId,
            ai.entry.exportName,
            EDGE_KIND_CODE[ai.edgeKind],
          )
        }

        // CSS @imports -> raw_imports
        for (const cssSpec of facts.cssImports) {
          const targetRel = resolver.resolve(file.relPath, file.workspace, cssSpec)
          if (!targetRel) continue
          const targetId = filePathToId.get(targetRel)
          if (!targetId) continue
          insRawImport.run(fileId, "default", targetId, "default", EDGE_KIND_CODE.style)
        }

        // Theme CSS dependencies for Vue components with styles / CSS vars
        if (file.kind === "vue" && (facts.hasStyleBlock || facts.usesCssVars)) {
          const ws = topology.workspaces.get(file.workspace)
          if (ws) {
            for (const depWs of ws.dependencies) {
              const depInfo = topology.workspaces.get(depWs)
              const cssFid = depInfo ? themeCssEntryByPkg.get(depInfo.packageName) : undefined
              if (cssFid) {
                insRawImport.run(fileId, "default", cssFid, "default", EDGE_KIND_CODE.style)
              }
            }
            for (const cssDep of ws.nuxtCssDeps) {
              const cssFid = themeCssEntryByPkg.get(cssDep)
              if (cssFid) {
                insRawImport.run(fileId, "default", cssFid, "default", EDGE_KIND_CODE.style)
              }
            }
          }
        }

        // Nitro $fetch('/api/...') -> raw_imports
        if (facts.apiCalls.length > 0) {
          const wsRoutes = apiRoutesByWs.get(file.workspace) ?? []
          for (const call of facts.apiCalls) {
            for (const rt of wsRoutes) {
              if (matchApiRoutePattern(call.route, rt.pattern)) {
                insRawImport.run(
                  fileId,
                  call.fromSymbol,
                  rt.fileId,
                  "default",
                  EDGE_KIND_CODE.api_route,
                )
              }
            }
          }
        }

        // Test mocks -> test_mocks
        for (const mk of facts.mocks) {
          const targetRel = resolver.resolve(file.relPath, file.workspace, mk.specifier)
          if (!targetRel) continue
          const targetId = filePathToId.get(targetRel)
          if (!targetId) continue
          insMock.run(fileId, targetId, mk.isPartial ? 1 : 0)
        }
      }

      // Resolve provide/inject & Prisma model edges against all known provide/prisma symbols
      const provideRows = this.db
        .prepare(
          `SELECT s.file_id, f.workspace, s.name
           FROM symbols s JOIN files f ON s.file_id = f.id WHERE s.kind = 'provide'`,
        )
        .all() as Array<{ file_id: number; workspace: string; name: string }>
      const providersByKey = new Map<string, Array<{ fileId: number; workspace: string }>>()
      for (const pr of provideRows) {
        const key = String(pr.name)
        if (!providersByKey.has(key)) providersByKey.set(key, [])
        providersByKey.get(key)!.push({
          fileId: Number(pr.file_id),
          workspace: String(pr.workspace),
        })
      }

      const prismaRows = this.db
        .prepare(
          `SELECT s.file_id, f.workspace, s.name
           FROM symbols s JOIN files f ON s.file_id = f.id WHERE s.kind IN ('prisma_model', 'prisma_enum')`,
        )
        .all() as Array<{ file_id: number; workspace: string; name: string }>
      const prismaByModel = new Map<string, Array<{ fileId: number; workspace: string }>>()
      for (const pm of prismaRows) {
        const mName = String(pm.name)
        if (!prismaByModel.has(mName)) prismaByModel.set(mName, [])
        prismaByModel.get(mName)!.push({
          fileId: Number(pm.file_id),
          workspace: String(pm.workspace),
        })
      }

      for (const [fileId, { file, facts }] of fileFactsById) {
        if (facts.provideInjectRefs.length > 0) {
          const ws = topology.workspaces.get(file.workspace)
          const allowedWs = new Set([file.workspace, ...(ws?.dependencies ?? [])])
          for (const inj of facts.provideInjectRefs) {
            const symKey = `__provide__:${inj.key}`
            for (const prov of providersByKey.get(symKey) ?? []) {
              if (allowedWs.has(prov.workspace) && prov.fileId !== fileId) {
                insRawImport.run(
                  fileId,
                  inj.fromSymbol,
                  prov.fileId,
                  symKey,
                  EDGE_KIND_CODE.provide_inject,
                )
              }
            }
          }
        }
        if (facts.prismaModelRefs.length > 0) {
          for (const pref of facts.prismaModelRefs) {
            const targets = prismaByModel.get(pref.modelName) ?? []
            for (const t of targets) {
              insRawImport.run(
                fileId,
                pref.fromSymbol,
                t.fileId,
                pref.modelName,
                EDGE_KIND_CODE.prisma_model,
              )
            }
          }
        }
      }

      // Resolve raw_imports & raw_reexports into concrete symbol-to-symbol edges
      // Build fast in-memory symbol & reexport lookup tables for resolution
      this.resolveSymbolEdges(
        options?.forceFull || existingRows.length === 0 ? null : dependentFileIds,
      )

      const generation = this.bumpGeneration()
      if (options?.forceFull || !options?.hintChangedPaths) {
        this.saveTopologyCache(topology)
      }
      this.db.exec("COMMIT")
      return {
        reparsedCount: parsedList.length,
        deletedCount: deletedPaths.length,
        generation,
      }
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  /**
   * Resolves concrete symbol-to-symbol edges (including transitive `export *` barrels)
   * without leaking sibling exports.
   */
  private resolveSymbolEdges(scopedSrcFileIds: Set<number> | null): void {
    const allSyms = this.db
      .prepare("SELECT id, file_id, name, kind, is_exported FROM symbols")
      .all() as Array<{
      id: number
      file_id: number
      name: string
      kind: string
      is_exported: number
    }>

    const fileSymMap = new Map<
      number,
      Map<string, { id: number; isExported: boolean; kind: string }>
    >()
    for (const s of allSyms) {
      const fid = Number(s.file_id)
      if (!fileSymMap.has(fid)) fileSymMap.set(fid, new Map())
      fileSymMap.get(fid)!.set(s.name, {
        id: Number(s.id),
        isExported: s.is_exported === 1,
        kind: s.kind,
      })
    }

    const allReexports = this.db
      .prepare(
        "SELECT src_file_id, target_file_id, import_name, export_name, is_type FROM raw_reexports",
      )
      .all() as Array<{
      src_file_id: number
      target_file_id: number
      import_name: string
      export_name: string
      is_type: number
    }>
    const reexportsByFile = new Map<number, typeof allReexports>()
    for (const r of allReexports) {
      const fid = Number(r.src_file_id)
      if (!reexportsByFile.has(fid)) reexportsByFile.set(fid, [])
      reexportsByFile.get(fid)!.push(r)
    }

    const insSym = this.db.prepare(`
      INSERT INTO symbols(file_id, name, kind, value_hash, type_hash, style_hash, is_exported)
      VALUES (?, ?, 'reexport', ?, ?, '', 1)
      ON CONFLICT(file_id, name) DO UPDATE SET
        value_hash = excluded.value_hash,
        type_hash = excluded.type_hash,
        is_exported = 1
      RETURNING id
    `)
    const insEdge = this.db.prepare(
      "INSERT OR IGNORE INTO edges(src_symbol_id, dst_symbol_id, edge_kind) VALUES (?, ?, ?)",
    )

    const ensureSymbol = (
      fileId: number,
      name: string,
      hashTag: string,
      isType: boolean,
    ): number => {
      const existing = fileSymMap.get(fileId)?.get(name)
      if (existing) return existing.id
      const row = insSym.get(fileId, name, isType ? "" : hashTag, hashTag) as {
        id: number
      }
      const id = Number(row.id)
      if (!fileSymMap.has(fileId)) fileSymMap.set(fileId, new Map())
      fileSymMap.get(fileId)!.set(name, { id, isExported: true, kind: "reexport" })
      return id
    }

    // Resolve (fileId, exportName) through direct symbols, named reexports, and `export *`
    const resolveExport = (
      fileId: number,
      exportName: string,
      seen = new Set<string>(),
    ): number[] => {
      const key = `${fileId}:${exportName}`
      if (seen.has(key)) return []
      seen.add(key)

      const direct = fileSymMap.get(fileId)?.get(exportName)
      if (direct && direct.kind !== "reexport") {
        return [direct.id]
      }

      const outIds: number[] = []
      const reList = reexportsByFile.get(fileId) ?? []
      // 1. Named reexports matching exportName
      for (const re of reList) {
        if (re.export_name === exportName && re.import_name !== "*") {
          const targets = resolveExport(Number(re.target_file_id), re.import_name, seen)
          if (targets.length > 0) {
            const bridgeId = ensureSymbol(
              fileId,
              exportName,
              `reexport:${re.target_file_id}:${re.import_name}`,
              re.is_type === 1,
            )
            for (const tid of targets) {
              insEdge.run(
                bridgeId,
                tid,
                re.is_type === 1 ? EDGE_KIND_CODE.type : EDGE_KIND_CODE.reexport,
              )
            }
            outIds.push(bridgeId)
          }
        }
      }
      if (outIds.length > 0) return outIds

      // 1b. Namespace reexports (`export * as ns from ...`)
      for (const re of reList) {
        if (re.export_name === exportName && re.import_name === "*") {
          const targets = collectAllExported(Number(re.target_file_id))
          if (targets.length > 0) {
            const bridgeId = ensureSymbol(
              fileId,
              exportName,
              `reexport-ns:${re.target_file_id}:${exportName}`,
              re.is_type === 1,
            )
            for (const tid of targets) {
              insEdge.run(
                bridgeId,
                tid,
                re.is_type === 1 ? EDGE_KIND_CODE.type : EDGE_KIND_CODE.reexport,
              )
            }
            outIds.push(bridgeId)
          }
        }
      }
      if (outIds.length > 0) return outIds

      // 2. Star reexports (`export * from ...`)
      for (const re of reList) {
        if (re.export_name === "*" && re.import_name === "*" && exportName !== "default") {
          const targets = resolveExport(Number(re.target_file_id), exportName, seen)
          if (targets.length > 0) {
            const bridgeId = ensureSymbol(
              fileId,
              exportName,
              `reexport:${re.target_file_id}:${exportName}`,
              re.is_type === 1,
            )
            for (const tid of targets) {
              insEdge.run(
                bridgeId,
                tid,
                re.is_type === 1 ? EDGE_KIND_CODE.type : EDGE_KIND_CODE.reexport,
              )
            }
            outIds.push(bridgeId)
          }
        }
      }

      // 3. Fallback: if exportName is "default" and module only has __module_init__ or single export
      if (outIds.length === 0 && direct) return [direct.id]
      return outIds
    }

    // Gather all exported symbols recursively for wildcard `import * as ns`
    const collectAllExported = (fileId: number, seen = new Set<number>()): number[] => {
      if (seen.has(fileId)) return []
      seen.add(fileId)
      const ids: number[] = []
      const syms = fileSymMap.get(fileId)
      if (syms) {
        for (const [name, info] of syms) {
          if (info.isExported && name !== "__module_init__") ids.push(info.id)
        }
      }
      for (const re of reexportsByFile.get(fileId) ?? []) {
        if (re.export_name === "*") {
          ids.push(...collectAllExported(Number(re.target_file_id), seen))
        } else {
          ids.push(...resolveExport(Number(re.target_file_id), re.import_name))
        }
      }
      return ids
    }

    // Clear old cross-file edges for scoped files (keep intra-file edges where src & dst share file_id)
    if (scopedSrcFileIds && scopedSrcFileIds.size > 0) {
      const fids = [...scopedSrcFileIds]
      const ph = fids.map(() => "?").join(",")
      this.db
        .prepare(
          `DELETE FROM edges WHERE src_symbol_id IN (SELECT id FROM symbols WHERE file_id IN (${ph}))
           AND dst_symbol_id NOT IN (SELECT id FROM symbols WHERE file_id IN (${ph}))`,
        )
        .run(...fids, ...fids)
    }

    const rawImports =
      scopedSrcFileIds && scopedSrcFileIds.size > 0
        ? (this.db
            .prepare(
              `SELECT src_file_id, src_symbol, target_file_id, imported_name, edge_kind
             FROM raw_imports WHERE src_file_id IN (${[...scopedSrcFileIds].map(() => "?").join(",")})`,
            )
            .all(...scopedSrcFileIds) as Array<{
            src_file_id: number
            src_symbol: string
            target_file_id: number
            imported_name: string
            edge_kind: number
          }>)
        : (this.db
            .prepare(
              "SELECT src_file_id, src_symbol, target_file_id, imported_name, edge_kind FROM raw_imports",
            )
            .all() as Array<{
            src_file_id: number
            src_symbol: string
            target_file_id: number
            imported_name: string
            edge_kind: number
          }>)

    for (const ri of rawImports) {
      const srcFileId = Number(ri.src_file_id)
      const dstFileId = Number(ri.target_file_id)
      const srcSym = fileSymMap.get(srcFileId)?.get(ri.src_symbol)
      if (!srcSym) continue

      if (ri.imported_name === "__module_init__") {
        const initSym = fileSymMap.get(dstFileId)?.get("__module_init__")
        if (initSym) {
          insEdge.run(srcSym.id, initSym.id, ri.edge_kind)
        }
        continue
      }

      if (ri.imported_name === "*") {
        for (const dstId of collectAllExported(dstFileId)) {
          insEdge.run(srcSym.id, dstId, ri.edge_kind)
        }
        continue
      }

      const resolvedDstIds = resolveExport(dstFileId, ri.imported_name)
      for (const dstId of resolvedDstIds) {
        insEdge.run(srcSym.id, dstId, ri.edge_kind)
      }
    }

    // Refresh existing bridge `reexport` symbols in scoped dependent files
    if (scopedSrcFileIds && scopedSrcFileIds.size > 0) {
      for (const fid of scopedSrcFileIds) {
        const syms = fileSymMap.get(fid)
        if (!syms) continue
        for (const [name, info] of syms) {
          if (info.kind === "reexport") {
            resolveExport(fid, name)
          }
        }
      }
    }
  }

  /** Loads or lazily rebuilds the binary CSR reverse-adjacency cache. */
  loadOrBuildCsr(): CsrGraph {
    const dbGen = this.getGeneration()
    if (existsSync(this.csrPath)) {
      const cached = CsrGraph.load(this.csrPath)
      if (cached && cached.generation === dbGen) {
        return cached
      }
    }

    const symRows = this.db.prepare("SELECT id, file_id FROM symbols").all() as Array<{
      id: number
      file_id: number
    }>
    let maxSymbolId = 0
    const symToFile = new Map<number, number>()
    for (const r of symRows) {
      const id = Number(r.id)
      if (id > maxSymbolId) maxSymbolId = id
      symToFile.set(id, Number(r.file_id))
    }

    const fileCountRow = this.db.prepare("SELECT MAX(id) AS m FROM files").get() as {
      m: number | null
    }
    const fileCount = Number(fileCountRow?.m ?? 0)

    const edgeRows = this.db
      .prepare("SELECT src_symbol_id, dst_symbol_id, edge_kind FROM edges")
      .all() as Array<{
      src_symbol_id: number
      dst_symbol_id: number
      edge_kind: number
    }>

    const csrEdges: CsrEdgeInput[] = edgeRows.map((e) => ({
      srcSymbolId: Number(e.src_symbol_id),
      dstSymbolId: Number(e.dst_symbol_id),
      edgeKindCode: Number(e.edge_kind),
    }))

    const csr = CsrGraph.buildFromEdges(dbGen, maxSymbolId, fileCount, symToFile, csrEdges)
    csr.save(this.csrPath)
    this.setMeta("csr_generation", String(dbGen))
    return csr
  }

  getAllFiles(): FileRecord[] {
    const rows = this.db
      .prepare(
        "SELECT id, path, workspace, content_hash, mtime_ms, kind, parse_status, has_dynamic_import FROM files",
      )
      .all() as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: Number(r.id),
      path: String(r.path),
      workspace: String(r.workspace),
      contentHash: String(r.content_hash),
      mtimeMs: Number(r.mtime_ms),
      kind: r.kind as FileKind,
      parseStatus: r.parse_status as FileRecord["parseStatus"],
      hasDynamicImport: Number(r.has_dynamic_import) === 1,
    }))
  }

  getSymbolsByFilePath(relPath: string): SymbolRecord[] {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.file_id, s.name, s.kind, s.value_hash, s.type_hash, s.style_hash, s.is_exported
         FROM symbols s JOIN files f ON s.file_id = f.id WHERE f.path = ?`,
      )
      .all(relPath) as Array<Record<string, unknown>>
    return rows.map((r) => ({
      id: Number(r.id),
      fileId: Number(r.file_id),
      name: String(r.name),
      kind: String(r.kind),
      valueHash: String(r.value_hash),
      typeHash: String(r.type_hash),
      styleHash: String(r.style_hash),
      isExported: Number(r.is_exported) === 1,
    }))
  }

  getSymbolIdMap(): Map<number, { fileId: number; filePath: string; name: string; kind: string }> {
    const rows = this.db
      .prepare(
        `SELECT s.id, s.file_id, f.path AS file_path, s.name, s.kind
         FROM symbols s JOIN files f ON s.file_id = f.id`,
      )
      .all() as Array<Record<string, unknown>>
    const map = new Map<number, { fileId: number; filePath: string; name: string; kind: string }>()
    for (const r of rows) {
      map.set(Number(r.id), {
        fileId: Number(r.file_id),
        filePath: String(r.file_path),
        name: String(r.name),
        kind: String(r.kind),
      })
    }
    return map
  }

  getTestMocks(): Map<number, Set<number>> {
    const rows = this.db
      .prepare("SELECT test_file_id, mocked_file_id FROM test_mocks WHERE is_partial = 0")
      .all() as Array<{ test_file_id: number; mocked_file_id: number }>
    const map = new Map<number, Set<number>>()
    for (const r of rows) {
      const tid = Number(r.test_file_id)
      if (!map.has(tid)) map.set(tid, new Set())
      map.get(tid)!.add(Number(r.mocked_file_id))
    }
    return map
  }

  getRoutes(): Array<{
    routePattern: string
    kind: "page" | "api"
    fileId: number
    filePath: string
    httpMethod: string
    workspace: string
  }> {
    const rows = this.db
      .prepare(
        `SELECT r.route_pattern, r.kind, r.file_id, f.path AS file_path, r.http_method, r.workspace
         FROM routes r JOIN files f ON r.file_id = f.id`,
      )
      .all() as Array<Record<string, unknown>>
    return rows.map((r) => ({
      routePattern: String(r.route_pattern),
      kind: r.kind as "page" | "api",
      fileId: Number(r.file_id),
      filePath: String(r.file_path),
      httpMethod: String(r.http_method),
      workspace: String(r.workspace),
    }))
  }

  getE2eSpecs(): Array<{
    fileId: number
    filePath: string
    workspace: string
    visitedRoutes: string[]
    liveApiRoutes: string[]
    mockedApiRoutes: string[]
    tags: string[]
  }> {
    const rows = this.db
      .prepare(
        `SELECT e.file_id, f.path AS file_path, f.workspace,
                e.visited_routes_json, e.live_api_routes_json, e.mocked_api_routes_json, e.tags_json
         FROM e2e_specs e JOIN files f ON e.file_id = f.id`,
      )
      .all() as Array<Record<string, unknown>>
    return rows.map((r) => ({
      fileId: Number(r.file_id),
      filePath: String(r.file_path),
      workspace: String(r.workspace),
      visitedRoutes: JSON.parse(String(r.visited_routes_json)) as string[],
      liveApiRoutes: JSON.parse(String(r.live_api_routes_json)) as string[],
      mockedApiRoutes: JSON.parse(String(r.mocked_api_routes_json)) as string[],
      tags: JSON.parse(String(r.tags_json)) as string[],
    }))
  }

  recordCoFailure(changedPath: string, e2eSpecPath: string, failed: boolean): void {
    this.db
      .prepare(
        `INSERT INTO co_failures(changed_path, e2e_spec_path, fail_count, total_runs, last_seen_ts)
         VALUES (?, ?, ?, 1, ?)
         ON CONFLICT(changed_path, e2e_spec_path) DO UPDATE SET
           fail_count = co_failures.fail_count + excluded.fail_count,
           total_runs = co_failures.total_runs + 1,
           last_seen_ts = excluded.last_seen_ts`,
      )
      .run(changedPath, e2eSpecPath, failed ? 1 : 0, Date.now())
  }

  getCoFailureRate(changedPaths: string[], e2eSpecPath: string): number {
    if (changedPaths.length === 0) return 0
    const ph = changedPaths.map(() => "?").join(",")
    const row = this.db
      .prepare(
        `SELECT SUM(fail_count) AS fails, SUM(total_runs) AS runs
         FROM co_failures WHERE e2e_spec_path = ? AND changed_path IN (${ph})`,
      )
      .get(e2eSpecPath, ...changedPaths) as
      { fails: number | null; runs: number | null } | undefined
    const fails = Number(row?.fails ?? 0)
    const runs = Number(row?.runs ?? 0)
    if (runs === 0) return 0
    // Laplace-smoothed co-failure rate
    return (fails + 0.5) / (runs + 2.0)
  }

  /** Persists workspace/auto-import/route metadata so warm runs skip directory traversal. */
  saveTopologyCache(topology: RepoTopology): void {
    const payload = {
      workspaces: [...topology.workspaces.entries()],
      packageToWorkspace: [...topology.packageToWorkspace.entries()],
      reverseWorkspaceDeps: [...topology.reverseWorkspaceDeps.entries()].map(([k, v]) => [
        k,
        [...v],
      ]),
      nuxtAutoImports: [...topology.nuxtAutoImports.entries()].map(([ws, m]) => [
        ws,
        [...m.entries()],
      ]),
      nitroAutoImports: [...topology.nitroAutoImports.entries()].map(([ws, m]) => [
        ws,
        [...m.entries()],
      ]),
      routes: topology.routes,
      e2eTestDirs: topology.e2eTestDirs,
      e2eServedWorkspaces: topology.e2eServedWorkspaces,
      e2eTestMatch: topology.e2eTestMatch,
    }
    this.setMeta("topology_cache_json", JSON.stringify(payload))
  }

  /** Reconstructs RepoTopology from SQLite without walking the filesystem. */
  loadCachedTopology(repoRoot: string, changedRelPaths: string[]): RepoTopology | null {
    const raw = this.getMeta("topology_cache_json")
    if (!raw) return null
    try {
      const parsed = JSON.parse(raw) as {
        workspaces: Array<[string, WorkspaceInfo]>
        packageToWorkspace: Array<[string, string]>
        reverseWorkspaceDeps: Array<[string, string[]]>
        nuxtAutoImports: Array<[string, Array<[string, AutoImportEntry]>]>
        nitroAutoImports?: Array<[string, Array<[string, AutoImportEntry]>]>
        routes: RouteEntry[]
        e2eTestDirs?: string[]
        e2eServedWorkspaces?: Array<{ testDir: string; workspace: string }>
        e2eTestMatch?: Array<{ dir: string; pattern: string }>
      }
      let absRoot = path.resolve(repoRoot)
      try {
        absRoot = realpathSync(absRoot)
      } catch {
        // ignore
      }
      const changedSet = new Set(changedRelPaths)
      const rows = this.db
        .prepare("SELECT path, workspace, kind, mtime_ms, size FROM files")
        .all() as Array<{
        path: string
        workspace: string
        kind: string
        mtime_ms: number
        size: number
      }>

      const files: DiscoveredFile[] = []
      const fileMap = new Map<string, DiscoveredFile>()
      for (const r of rows) {
        const relPath = String(r.path)
        const absPath = path.join(absRoot, relPath)
        let mtimeMs = Number(r.mtime_ms)
        let size = Number(r.size)
        if (changedSet.has(relPath)) {
          try {
            const st = statSync(absPath)
            mtimeMs = st.mtimeMs
            size = st.size
          } catch {
            // file may not exist on working tree
          }
        }
        const df: DiscoveredFile = {
          relPath,
          absPath,
          workspace: String(r.workspace),
          kind: r.kind as FileKind,
          mtimeMs,
          size,
        }
        files.push(df)
        fileMap.set(relPath, df)
      }

      return {
        repoRoot: absRoot,
        workspaces: new Map(parsed.workspaces),
        packageToWorkspace: new Map(parsed.packageToWorkspace),
        reverseWorkspaceDeps: new Map(
          parsed.reverseWorkspaceDeps.map(([k, arr]) => [k, new Set(arr)]),
        ),
        files,
        fileMap,
        nuxtAutoImports: new Map(
          parsed.nuxtAutoImports.map(([ws, entries]) => [ws, new Map(entries)]),
        ),
        nitroAutoImports: new Map(
          (parsed.nitroAutoImports ?? []).map(([ws, entries]) => [ws, new Map(entries)]),
        ),
        routes: parsed.routes,
        e2eTestDirs: parsed.e2eTestDirs ?? [],
        e2eServedWorkspaces: parsed.e2eServedWorkspaces ?? [],
        e2eTestMatch: parsed.e2eTestMatch ?? [],
      }
    } catch {
      return null
    }
  }

  /** Whether any file imports or re-exports from this one. */
  hasImporters(fileId: number): boolean {
    return (
      this.db
        .prepare(
          "SELECT 1 FROM raw_imports WHERE target_file_id = ? UNION ALL SELECT 1 FROM raw_reexports WHERE target_file_id = ? LIMIT 1",
        )
        .get(fileId, fileId) !== undefined
    )
  }

  /** Files each file imports or re-exports from. */
  getImportTargets(): Map<number, Set<number>> {
    const rows = this.db
      .prepare(
        "SELECT src_file_id AS src, target_file_id AS dst FROM raw_imports UNION SELECT src_file_id, target_file_id FROM raw_reexports",
      )
      .all() as Array<{ src: number; dst: number }>
    const out = new Map<number, Set<number>>()
    for (const { src, dst } of rows) {
      const targets = out.get(Number(src))
      if (targets) targets.add(Number(dst))
      else out.set(Number(src), new Set([Number(dst)]))
    }
    return out
  }

  getContentRefs(): Array<{
    filePath: string
    kind: string
    workspace: string
    pattern: string
  }> {
    return this.db
      .prepare(
        "SELECT f.path AS filePath, f.kind AS kind, f.workspace AS workspace, c.pattern AS pattern FROM content_refs c JOIN files f ON f.id = c.file_id",
      )
      .all() as Array<{
      filePath: string
      kind: string
      workspace: string
      pattern: string
    }>
  }

  insertDynamicEdges(
    entries: Array<{ testFile: string; targetFile: string; source?: string }>,
  ): number {
    const ins = this.db.prepare(
      "INSERT OR IGNORE INTO dynamic_edges(test_file_path, target_file_path, source) VALUES (?, ?, ?)",
    )
    this.db.exec("BEGIN")
    try {
      for (const e of entries) {
        ins.run(e.testFile, e.targetFile, e.source ?? "coverage")
      }
      this.db.exec("COMMIT")
      return entries.length
    } catch (err) {
      this.db.exec("ROLLBACK")
      throw err
    }
  }

  getDynamicTestsForTargets(
    targetPaths: string[],
  ): Array<{ testFile: string; targetFile: string }> {
    if (targetPaths.length === 0) return []
    const ph = targetPaths.map(() => "?").join(",")
    const rows = this.db
      .prepare(
        `SELECT test_file_path, target_file_path FROM dynamic_edges WHERE target_file_path IN (${ph})`,
      )
      .all(...targetPaths) as Array<{
      test_file_path: string
      target_file_path: string
    }>
    return rows.map((r) => ({
      testFile: String(r.test_file_path),
      targetFile: String(r.target_file_path),
    }))
  }

  /** Forward edges helper for transitive mock verification */
  getForwardAdjacency(): Map<number, Array<{ dstSymbolId: number; edgeKindCode: number }>> {
    const rows = this.db
      .prepare("SELECT src_symbol_id, dst_symbol_id, edge_kind FROM edges")
      .all() as Array<{
      src_symbol_id: number
      dst_symbol_id: number
      edge_kind: number
    }>
    const fwd = new Map<number, Array<{ dstSymbolId: number; edgeKindCode: number }>>()
    for (const r of rows) {
      const s = Number(r.src_symbol_id)
      if (!fwd.has(s)) fwd.set(s, [])
      fwd.get(s)!.push({
        dstSymbolId: Number(r.dst_symbol_id),
        edgeKindCode: Number(r.edge_kind),
      })
    }
    return fwd
  }
}

export { EDGE_KIND_CODE, type EdgeKind }
