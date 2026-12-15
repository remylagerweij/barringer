import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import path from "node:path"
import { parseSync } from "oxc-parser"
import type {
  AutoImportEntry,
  BlastRadiusConfig,
  FileKind,
  RouteEntry,
  WorkspaceInfo,
} from "../types.js"

export interface DiscoveredFile {
  relPath: string
  absPath: string
  workspace: string
  kind: FileKind
  mtimeMs: number
  size: number
}

export interface RepoTopology {
  repoRoot: string
  workspaces: Map<string, WorkspaceInfo>
  packageToWorkspace: Map<string, string>
  reverseWorkspaceDeps: Map<string, Set<string>>
  files: DiscoveredFile[]
  fileMap: Map<string, DiscoveredFile>
  nuxtAutoImports: Map<string, Map<string, AutoImportEntry>> // workspace -> symbol/componentName -> entry
  nitroAutoImports: Map<string, Map<string, AutoImportEntry>> // workspace -> server/utils export -> entry
  routes: RouteEntry[]
}

const SOURCE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"])
const VUE_EXT = ".vue"
const CSS_EXTS = new Set([".css", ".scss", ".sass", ".less"])

export function toPosix(p: string): string {
  return p.split(path.sep).join("/")
}

export function classifyFileKind(relPath: string, config: BlastRadiusConfig): FileKind {
  if (config.docIgnorePatterns.some((re) => re.test(relPath))) {
    return "other"
  }
  if (
    config.globalFailOpenPatterns.some((re) => re.test(relPath)) ||
    config.scopedFailOpenPatterns.some((re) => re.test(relPath))
  ) {
    return "config"
  }
  if (
    config.testE2ePatterns.some((re) => re.test(relPath)) ||
    /(^|\/)tests?\/e2e\/.*\.(spec|test)\.(ts|js|mts|mjs)$/.test(relPath)
  ) {
    return "test_e2e"
  }
  if (
    config.testComponentPatterns.some((re) => re.test(relPath)) ||
    /\.spec\.(ts|js|mts|mjs)$/.test(relPath) ||
    /\/test\/component\//.test(relPath)
  ) {
    return "test_component"
  }
  if (
    config.testUnitPatterns.some((re) => re.test(relPath)) ||
    /\.test\.(ts|js|mts|mjs|cts|cjs)$/.test(relPath)
  ) {
    return "test_unit"
  }
  const ext = path.posix.extname(relPath).toLowerCase()
  if (ext === VUE_EXT) return "vue"
  if (ext === ".prisma") return "prisma"
  if (CSS_EXTS.has(ext)) return "css"
  if (SOURCE_EXTS.has(ext)) return "source"
  return "other"
}

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    return JSON.parse(readFileSync(filePath, "utf8")) as Record<string, unknown>
  } catch {
    return null
  }
}

function parseWorkspaceGlobs(repoRoot: string): string[] {
  const globs = new Set<string>()
  const rootPkg = readJsonSafe(path.join(repoRoot, "package.json"))
  const ws = rootPkg?.workspaces
  if (Array.isArray(ws)) {
    for (const g of ws) if (typeof g === "string") globs.add(g)
  } else if (ws && typeof ws === "object" && Array.isArray((ws as Record<string, unknown>).packages)) {
    for (const g of (ws as Record<string, unknown>).packages as unknown[]) {
      if (typeof g === "string") globs.add(g)
    }
  }
  const pnpmWsPath = path.join(repoRoot, "pnpm-workspace.yaml")
  if (existsSync(pnpmWsPath)) {
    const raw = readFileSync(pnpmWsPath, "utf8")
    for (const line of raw.split("\n")) {
      const m = line.match(/^\s*-\s*["']?([^"'\s#]+)["']?/)
      if (m) globs.add(m[1])
    }
  }
  if (globs.size === 0) {
    if (existsSync(path.join(repoRoot, "apps"))) globs.add("apps/*")
    if (existsSync(path.join(repoRoot, "packages"))) globs.add("packages/*")
  }
  return [...globs]
}

function expandWorkspaceDirs(repoRoot: string, patterns: string[]): string[] {
  const dirs = new Set<string>()
  for (const pat of patterns) {
    const clean = pat.replace(/\/+$/, "")
    if (clean.endsWith("/*")) {
      const base = clean.slice(0, -2)
      const absBase = path.join(repoRoot, base)
      if (!existsSync(absBase)) continue
      for (const entry of readdirSync(absBase, { withFileTypes: true })) {
        if (!entry.isDirectory() || entry.name.startsWith(".")) continue
        const wsDir = path.posix.join(base, entry.name)
        if (existsSync(path.join(repoRoot, wsDir, "package.json"))) {
          dirs.add(wsDir)
        }
      }
    } else {
      if (existsSync(path.join(repoRoot, clean, "package.json"))) {
        dirs.add(clean)
      }
    }
  }
  return [...dirs].sort()
}

function flattenExports(exp: unknown, out: Record<string, string>, prefix = "."): void {
  if (typeof exp === "string") {
    out[prefix] = exp
    return
  }
  if (!exp || typeof exp !== "object") return
  const obj = exp as Record<string, unknown>
  if (typeof obj.import === "string") {
    out[prefix] = obj.import
    return
  }
  if (typeof obj.default === "string") {
    out[prefix] = obj.default
    return
  }
  if (typeof obj.types === "string") {
    out[prefix] = obj.types
    return
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k.startsWith(".")) {
      flattenExports(v, out, k)
    }
  }
}

function extractStringLiterals(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") return
  const obj = node as Record<string, unknown>
  if (obj.type === "Literal" && typeof obj.value === "string") {
    out.push(obj.value)
    return
  }
  for (const val of Object.values(obj)) {
    if (Array.isArray(val)) {
      for (const item of val) extractStringLiterals(item, out)
    } else if (val && typeof val === "object") {
      extractStringLiterals(val, out)
    }
  }
}

function parseNuxtConfigMetadata(
  repoRoot: string,
  wsRootDir: string,
): { isNuxt: boolean; extendsDirs: string[]; cssDeps: string[] } {
  const candidates = ["nuxt.config.ts", "nuxt.config.js", "nuxt.config.mjs"]
  let configPath: string | null = null
  for (const c of candidates) {
    const p = path.join(repoRoot, wsRootDir, c)
    if (existsSync(p)) {
      configPath = p
      break
    }
  }
  if (!configPath) return { isNuxt: false, extendsDirs: [], cssDeps: [] }

  const extendsDirs: string[] = []
  const cssDeps: string[] = []
  try {
    const code = readFileSync(configPath, "utf8")
    const parsed = parseSync(configPath, code, { rawTransfer: true })
    const visit = (node: unknown) => {
      if (!node || typeof node !== "object") return
      const obj = node as Record<string, unknown>
      if (obj.type === "Property" && obj.key && typeof obj.key === "object") {
        const key = obj.key as Record<string, unknown>
        const keyName =
          key.type === "Identifier"
            ? String(key.name)
            : key.type === "Literal"
              ? String(key.value)
              : ""
        if (keyName === "extends") {
          const vals: string[] = []
          extractStringLiterals(obj.value, vals)
          for (const rawExt of vals) {
            if (rawExt.startsWith(".")) {
              const resolved = path.posix.normalize(path.posix.join(wsRootDir, rawExt))
              extendsDirs.push(resolved)
            } else {
              extendsDirs.push(rawExt)
            }
          }
        } else if (keyName === "css") {
          extractStringLiterals(obj.value, cssDeps)
        }
      }
      for (const val of Object.values(obj)) {
        if (Array.isArray(val)) for (const item of val) visit(item)
        else if (val && typeof val === "object") visit(val)
      }
    }
    visit(parsed.program)
  } catch {
    // ignore malformed nuxt config during discovery; fail-open will catch edits anyway
  }
  return { isNuxt: true, extendsDirs, cssDeps }
}

function walkRepoFiles(
  repoRoot: string,
  config: BlastRadiusConfig,
  workspaceDirs: string[],
): DiscoveredFile[] {
  const ignoreSet = new Set(config.ignoreDirNames)
  const sortedWs = [...workspaceDirs].sort((a, b) => b.length - a.length)
  const result: DiscoveredFile[] = []

  const resolveWorkspace = (relPath: string): string => {
    for (const ws of sortedWs) {
      if (relPath === ws || relPath.startsWith(ws + "/")) return ws
    }
    return "."
  }

  const walk = (absDir: string, relDir: string) => {
    let entries
    try {
      entries = readdirSync(absDir, { withFileTypes: true })
    } catch {
      return
    }
    for (const entry of entries) {
      if (entry.name === ".DS_Store") continue
      if (entry.isDirectory()) {
        // Keep .github/workflows for fail-open, skip .git, .nuxt, node_modules, etc.
        if (ignoreSet.has(entry.name)) continue
        if (entry.name.startsWith(".") && entry.name !== ".github") continue
        const nextRel = relDir ? `${relDir}/${entry.name}` : entry.name
        walk(path.join(absDir, entry.name), nextRel)
      } else if (entry.isFile()) {
        const relPath = relDir ? `${relDir}/${entry.name}` : entry.name
        const absPath = path.join(absDir, entry.name)
        const kind = classifyFileKind(relPath, config)
        let st
        try {
          st = statSync(absPath)
        } catch {
          continue
        }
        result.push({
          relPath,
          absPath,
          workspace: resolveWorkspace(relPath),
          kind,
          mtimeMs: st.mtimeMs,
          size: st.size,
        })
      }
    }
  }

  walk(repoRoot, "")
  return result
}

export function nuxtPageFileToRoute(relFromPages: string): string {
  // e.g. "index.vue" -> "/", "catalog/index.vue" -> "/catalog", "catalog/[slug].vue" -> "/catalog/:slug"
  let route = relFromPages.replace(/\.vue$/, "")
  route = route.replace(/(^|\/)index$/, "")
  route = route.replace(/\[\.\.\.([^\]]+)\]/g, ":$1*")
  route = route.replace(/\[([^\]]+)\]/g, ":$1")
  if (!route.startsWith("/")) route = "/" + route
  return route === "" ? "/" : route
}

export function nitroApiFileToRoute(relFromApi: string): { routePattern: string; httpMethod: string } {
  // e.g. "vehicles/[slug].get.ts" -> "/api/vehicles/:slug", method "GET"
  const noExt = relFromApi.replace(/\.(ts|js|mjs|cjs)$/, "")
  const methodMatch = noExt.match(/\.(get|post|put|patch|delete|head|options)$/i)
  const httpMethod = methodMatch ? methodMatch[1].toUpperCase() : "ANY"
  let clean = methodMatch ? noExt.slice(0, -methodMatch[0].length) : noExt
  clean = clean.replace(/(^|\/)index$/, "")
  clean = clean.replace(/\[\.\.\.([^\]]+)\]/g, ":$1*")
  clean = clean.replace(/\[([^\]]+)\]/g, ":$1")
  const routePattern = clean ? `/api/${clean}` : "/api"
  return { routePattern, httpMethod }
}

function toPascalCase(name: string): string {
  return name
    .replace(/\.vue$/, "")
    .split(/[-_/]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join("")
}

export function toKebabCase(name: string): string {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1-$2")
    .toLowerCase()
}

function scanExportedNamesFast(absPath: string): string[] {
  try {
    const code = readFileSync(absPath, "utf8")
    const parsed = parseSync(absPath, code, { rawTransfer: true })
    const names: string[] = []
    for (const exp of parsed.module.staticExports) {
      for (const entry of exp.entries) {
        if (entry.exportName.name && entry.exportName.name !== "default") {
          names.push(entry.exportName.name)
        }
      }
    }
    return names
  } catch {
    return []
  }
}

export function discoverTopology(repoRoot: string, config: BlastRadiusConfig): RepoTopology {
  let absRoot = path.resolve(repoRoot)
  try {
    absRoot = realpathSync(absRoot)
  } catch {
    // keep resolved path
  }
  const globs = parseWorkspaceGlobs(absRoot)
  const workspaceDirs = expandWorkspaceDirs(absRoot, globs)

  const workspaces = new Map<string, WorkspaceInfo>()
  const packageToWorkspace = new Map<string, string>()

  const rootPkg = readJsonSafe(path.join(absRoot, "package.json"))
  const rootPkgName = typeof rootPkg?.name === "string" ? rootPkg.name : "root"
  workspaces.set(".", {
    name: ".",
    packageName: rootPkgName,
    rootDir: ".",
    kind: "root",
    isNuxt: false,
    nuxtExtends: [],
    nuxtCssDeps: [],
    dependencies: [],
    exportsMap: {},
  })

  for (const dir of workspaceDirs) {
    const pkg = readJsonSafe(path.join(absRoot, dir, "package.json")) ?? {}
    const packageName = typeof pkg.name === "string" ? pkg.name : dir
    const exportsMap: Record<string, string> = {}
    flattenExports(pkg.exports, exportsMap)
    if (Object.keys(exportsMap).length === 0 && typeof pkg.main === "string") {
      exportsMap["."] = pkg.main
    }
    const nuxtMeta = parseNuxtConfigMetadata(absRoot, dir)
    const kind: WorkspaceInfo["kind"] = dir.startsWith("apps/") ? "app" : "package"
    workspaces.set(dir, {
      name: dir,
      packageName,
      rootDir: dir,
      kind,
      isNuxt: nuxtMeta.isNuxt,
      nuxtExtends: nuxtMeta.extendsDirs,
      nuxtCssDeps: nuxtMeta.cssDeps,
      dependencies: [],
      exportsMap,
    })
    packageToWorkspace.set(packageName, dir)
  }

  // Build workspace dependencies + reverse dependents
  const reverseWorkspaceDeps = new Map<string, Set<string>>()
  for (const dir of workspaces.keys()) reverseWorkspaceDeps.set(dir, new Set())

  for (const dir of workspaceDirs) {
    const pkg = readJsonSafe(path.join(absRoot, dir, "package.json")) ?? {}
    const depObjs = [pkg.dependencies, pkg.devDependencies, pkg.peerDependencies]
    const deps = new Set<string>()
    for (const d of depObjs) {
      if (!d || typeof d !== "object") continue
      for (const depName of Object.keys(d as Record<string, unknown>)) {
        const targetWs = packageToWorkspace.get(depName)
        if (targetWs && targetWs !== dir) deps.add(targetWs)
      }
    }
    const info = workspaces.get(dir)!
    for (const ext of info.nuxtExtends) {
      const targetWs = workspaces.has(ext) ? ext : packageToWorkspace.get(ext)
      if (targetWs && targetWs !== dir) deps.add(targetWs)
    }
    info.dependencies = [...deps]
    for (const targetWs of deps) {
      reverseWorkspaceDeps.get(targetWs)?.add(dir)
    }
  }

  const files = walkRepoFiles(absRoot, config, workspaceDirs)
  const fileMap = new Map<string, DiscoveredFile>()
  for (const f of files) fileMap.set(f.relPath, f)

  // Discover Nuxt routes & auto-import registries (client + Nitro server/utils)
  const routes: RouteEntry[] = []
  const nuxtAutoImports = new Map<string, Map<string, AutoImportEntry>>()
  const nitroAutoImports = new Map<string, Map<string, AutoImportEntry>>()

  const filesByWs = new Map<string, DiscoveredFile[]>()
  for (const f of files) {
    if (!filesByWs.has(f.workspace)) filesByWs.set(f.workspace, [])
    filesByWs.get(f.workspace)!.push(f)
  }

  // Register page & API routes
  for (const f of files) {
    const ws = workspaces.get(f.workspace)
    if (!ws || ws.kind === "root") continue
    const relInWs = f.relPath.slice(ws.rootDir.length + 1)

    if (f.kind === "vue") {
      const pagePrefix = relInWs.startsWith("app/pages/")
        ? "app/pages/"
        : relInWs.startsWith("pages/")
          ? "pages/"
          : null
      if (pagePrefix) {
        const pattern = nuxtPageFileToRoute(relInWs.slice(pagePrefix.length))
        routes.push({
          routePattern: pattern,
          kind: "page",
          filePath: f.relPath,
          httpMethod: "GET",
          workspace: ws.name,
        })
      }
    } else if (f.kind === "source") {
      const apiPrefix = relInWs.startsWith("server/api/") ? "server/api/" : null
      if (apiPrefix) {
        const { routePattern, httpMethod } = nitroApiFileToRoute(relInWs.slice(apiPrefix.length))
        routes.push({
          routePattern,
          kind: "api",
          filePath: f.relPath,
          httpMethod,
          workspace: ws.name,
        })
      }
    }
  }

  // Build Nuxt auto-import registry for each Nuxt app (scanning extended layers first, then app itself)
  for (const [wsName, ws] of workspaces) {
    if (!ws.isNuxt) continue
    const registry = new Map<string, AutoImportEntry>()
    const layerChain: string[] = []
    for (const ext of ws.nuxtExtends) {
      const targetWs = workspaces.has(ext) ? ext : packageToWorkspace.get(ext)
      if (targetWs) layerChain.push(targetWs)
    }
    layerChain.push(wsName)

    for (const layerWs of layerChain) {
      const layerFiles = filesByWs.get(layerWs) ?? []
      for (const f of layerFiles) {
        const relInLayer = f.relPath.slice(layerWs.length + 1)
        if (
          f.kind === "vue" &&
          /^(?:app\/components|src\/components|components)\//.test(relInLayer)
        ) {
          const base = path.posix.basename(relInLayer, ".vue")
          const pascal = toPascalCase(base)
          const entry: AutoImportEntry = {
            name: pascal,
            filePath: f.relPath,
            exportName: "default",
            kind: "component",
          }
          registry.set(pascal, entry)
          registry.set(toKebabCase(pascal), entry)
        } else if (
          f.kind === "source" &&
          /^(?:app\/(?:composables|utils|stores)|src\/(?:composables|utils|stores)|(?:composables|utils|stores))\//.test(
            relInLayer,
          )
        ) {
          const kind: AutoImportEntry["kind"] = relInLayer.includes("/stores/")
            ? "store"
            : relInLayer.includes("/utils/")
              ? "util"
              : "composable"
          for (const expName of scanExportedNamesFast(f.absPath)) {
            registry.set(expName, {
              name: expName,
              filePath: f.relPath,
              exportName: expName,
              kind,
            })
          }
        }
      }
    }
    nuxtAutoImports.set(wsName, registry)
  }

  // Build Nitro server/utils/* auto-import registry for every workspace
  for (const [wsName, ws] of workspaces) {
    if (ws.kind === "root") continue
    const nitroReg = new Map<string, AutoImportEntry>()
    const wsFiles = filesByWs.get(wsName) ?? []
    for (const f of wsFiles) {
      if (f.kind !== "source") continue
      const relInWs = f.relPath.slice(wsName.length + 1)
      if (/^server\/utils\//.test(relInWs)) {
        for (const expName of scanExportedNamesFast(f.absPath)) {
          nitroReg.set(expName, {
            name: expName,
            filePath: f.relPath,
            exportName: expName,
            kind: "util",
          })
        }
      }
    }
    if (nitroReg.size > 0) {
      nitroAutoImports.set(wsName, nitroReg)
    }
  }

  return {
    repoRoot: absRoot,
    workspaces,
    packageToWorkspace,
    reverseWorkspaceDeps,
    files,
    fileMap,
    nuxtAutoImports,
    nitroAutoImports,
    routes,
  }
}
