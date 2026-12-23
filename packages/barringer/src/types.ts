export const EDGE_KIND_CODE = {
  value: 1,
  type: 2,
  style: 3,
  side_effect: 4,
  template_component: 5,
  nuxt_auto_import: 6,
  api_route: 7,
  reexport: 8,
  provide_inject: 9,
  prisma_model: 10,
  dynamic_coverage: 11,
} as const

export type EdgeKind = keyof typeof EDGE_KIND_CODE

export const CODE_TO_EDGE_KIND: Record<number, EdgeKind> = Object.fromEntries(
  Object.entries(EDGE_KIND_CODE).map(([k, v]) => [v, k as EdgeKind]),
) as Record<number, EdgeKind>

export type FileKind =
  | "source"
  | "vue"
  | "css"
  | "prisma"
  | "test_unit"
  | "test_component"
  | "test_e2e"
  | "config"
  | "other"

export type ParseStatus = "ok" | "error" | "skipped"

export interface SymbolRecord {
  id: number
  fileId: number
  name: string
  kind: string
  valueHash: string
  typeHash: string
  styleHash: string
  isExported: boolean
}

export interface FileRecord {
  id: number
  path: string
  workspace: string
  contentHash: string
  mtimeMs: number
  kind: FileKind
  parseStatus: ParseStatus
  hasDynamicImport: boolean
}

export interface WorkspaceInfo {
  name: string
  packageName: string
  rootDir: string // posix relative to repo root, or "." for root
  kind: "app" | "package" | "root"
  isNuxt: boolean
  nuxtExtends: string[] // relative workspace rootDirs
  nuxtCssDeps: string[] // package names or paths
  dependencies: string[] // workspace names depended on
  exportsMap: Record<string, string>
}

export interface AutoImportEntry {
  name: string
  filePath: string // posix relative to repo root
  exportName: string
  kind: "component" | "composable" | "util" | "store"
}

export interface RouteEntry {
  routePattern: string
  kind: "page" | "api"
  filePath: string
  httpMethod: string
  workspace: string
}

export interface ScopedWorkspaceRule {
  pattern: RegExp
  workspaces: string[]
}

export interface BlastRadiusConfig {
  globalFailOpenPatterns: RegExp[]
  scopedFailOpenPatterns: RegExp[]
  scopedWorkspaceRules: ScopedWorkspaceRule[]
  /**
   * What a changed app shell file (`app.vue`, `plugins/`, `layouts/`) selects: every test of the
   * workspaces it can affect (`all`), or every E2E spec, with unit and component tests following
   * the graph (`e2e`).
   */
  appShellFailOpen: "all" | "e2e"
  docIgnorePatterns: RegExp[]
  ignoreDirNames: string[]
  e2eHighThreshold: number
  e2eMustRunThreshold: number
  testUnitPatterns: RegExp[]
  testComponentPatterns: RegExp[]
  testE2ePatterns: RegExp[]
}

export interface FailOpenTrigger {
  scope: "none" | "scoped" | "global"
  reasons: Array<{ file: string; rule: string; workspace?: string }>
  escalatedWorkspaces: string[]
  /** Workspaces whose E2E specs all run although their other tests follow the graph. */
  e2eEscalatedWorkspaces: string[]
}

export interface ProvenanceHop {
  fromFile: string
  fromSymbol: string
  edgeKind: EdgeKind | "fail_open" | "self_edit" | "intra_file"
  toFile: string
  toSymbol: string
}

export interface E2EScoreResult {
  specPath: string
  workspace: string
  probability: number
  tier: "must-run" | "high-priority" | "low-priority"
  features: E2EFeatureVector
  contributions: Record<keyof E2EFeatureVector, number>
  baseScore: number
  matchedRoutes: string[]
}

export interface E2EFeatureVector {
  directRouteMatch: number
  apiRouteLiveMatch: number
  apiRouteMockedOnly: number
  minGraphDistance: number
  impactedPublicSymbolCount: number
  impactedStoreCount: number
  impactedSharedLayoutOrMiddleware: number
  impactedComponentCount: number
  styleOnlyChange: number
  tagDomainOverlap: number
  sameApp: number
  historicalCoFailureRate: number
}

export interface BlastRadiusResult {
  baseRef: string | null
  headRef: string | null
  changedFiles: string[]
  dirtySeeds: Array<{
    file: string
    symbol: string
    channel: "value" | "type" | "style" | "lifecycle"
  }>
  failOpen: FailOpenTrigger
  impacted: {
    modules: string[]
    components: string[]
    pages: string[]
    routes: string[]
    unitTests: string[]
    componentTests: string[]
    typecheckFiles: string[]
    typecheckWorkspaces: string[]
    workspaces: string[]
  }
  e2e: E2EScoreResult[]
  timingsMs: {
    diffMs: number
    syncMs: number
    csrMs: number
    analyzeMs: number
    e2eMs: number
    totalMs: number
  }
  provenance: Map<string, ProvenanceHop[]>
}

export interface ExplainResult {
  target: string
  triggered: boolean
  category: "deterministic" | "typecheck" | "fail_open" | "e2e_gbdt" | "not_triggered"
  chain: ProvenanceHop[]
  failOpenReasons?: Array<{ file: string; rule: string; workspace?: string }>
  e2eScore?: E2EScoreResult
  mockBlockedBy?: string[]
}
