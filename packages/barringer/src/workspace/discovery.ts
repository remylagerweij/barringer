import { existsSync, readdirSync, readFileSync, realpathSync, statSync } from "node:fs"
import path from "node:path"
import { parseSync } from "oxc-parser"
import { classificationKey } from "../config.js"
import { globToRegexBody } from "../parser/content-refs.js"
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
  /** Repo-relative `testDir`s of Playwright configs; specs under them are E2E wherever they live. */
  e2eTestDirs: string[]
  /** Workspaces a Playwright `webServer` starts, per testDir whose specs run against them. */
  e2eServedWorkspaces: Array<{ testDir: string; workspace: string }>
  /** Playwright `testMatch` patterns (regex sources) per dir, for specs not named `*.spec`/`*.test`. */
  e2eTestMatch: E2eTestMatch[]
  /** The config the files were classified with; absent on a topology restored from the graph. */
  classification?: string
}

const SOURCE_EXTS = new Set([".ts", ".tsx", ".mts", ".cts", ".js", ".jsx", ".mjs", ".cjs"])
const VUE_EXT = ".vue"
const CSS_EXTS = new Set([".css", ".scss", ".sass", ".less"])

export function toPosix(p: string): string {
  return p.split(path.sep).join("/")
}

const PLAYWRIGHT_CONFIG = /^playwright(?:\.[^/]+)?\.config\.(?:ts|mts|cts|js|mjs|cjs)$/
const TEST_FILE = /\.(?:spec|test)\.(?:ts|tsx|js|jsx|mts|mjs|cts|cjs)$/

/** `dirs` lists testDirs and `!dir` for workspaces nested in one; the most specific entry wins. */
function isUnder(relPath: string, dirs: readonly string[]): boolean {
  let best: string | undefined
  for (const d of dirs) {
    const dir = d.replace(/^!/, "")
    if (
      (dir === "." || relPath.startsWith(dir + "/")) &&
      (!best || dir.length > best.replace(/^!/, "").length)
    )
      best = d
  }
  return best !== undefined && !best.startsWith("!")
}

/** Reads every literal `testDir` in a workspace's Playwright configs, including per-project ones. */
export function discoverPlaywrightTestDirs(repoRoot: string, workspaceDirs: string[]): string[] {
  const dirs = new Set<string>()
  for (const ws of [".", ...workspaceDirs]) {
    let entries: string[]
    try {
      entries = readdirSync(path.join(repoRoot, ws))
    } catch {
      continue
    }
    for (const name of entries) {
      if (!PLAYWRIGHT_CONFIG.test(name)) continue
      const rel = ws === "." ? name : `${ws}/${name}`
      let code: string
      try {
        code = readFileSync(path.join(repoRoot, rel), "utf8")
      } catch {
        continue
      }
      for (const lit of playwrightTestDirLiterals(rel, code)) {
        const joined = path.posix.normalize(path.posix.join(ws, lit))
        const dir = joined.replace(/\/+$/, "")
        if (dir.startsWith("..") || dir === ws || dir === "." || workspaceDirs.includes(dir))
          continue
        dirs.add(dir)
        // Workspaces nested in a testDir (fixture apps, or `testDir: "./apps"`) keep their own tests.
        for (const w of workspaceDirs) if (w.startsWith(dir + "/")) dirs.add(`!${w}`)
      }
    }
  }
  return [...dirs].sort()
}

export interface E2eTestMatch {
  dir: string
  pattern: string
}

export function discoverPlaywrightTestMatch(
  repoRoot: string,
  workspaceDirs: string[],
): E2eTestMatch[] {
  const out: E2eTestMatch[] = []
  for (const ws of [".", ...workspaceDirs]) {
    let entries: string[]
    try {
      entries = readdirSync(path.join(repoRoot, ws))
    } catch {
      continue
    }
    for (const name of entries) {
      if (!PLAYWRIGHT_CONFIG.test(name)) continue
      const rel = ws === "." ? name : `${ws}/${name}`
      let code: string
      try {
        code = readFileSync(path.join(repoRoot, rel), "utf8")
      } catch {
        continue
      }
      const patterns = playwrightTestMatchPatterns(rel, code)
      if (patterns.length === 0) continue
      const dirs = playwrightTestDirLiterals(rel, code).map((lit) =>
        path.posix.normalize(path.posix.join(ws, lit)).replace(/\/+$/, ""),
      )
      for (const dir of dirs.length > 0 ? dirs : [ws])
        for (const pattern of patterns) if (!dir.startsWith("..")) out.push({ dir, pattern })
    }
  }
  return out
}

function matchesTestMatch(relPath: string, matches: readonly E2eTestMatch[]): boolean {
  if (TEST_FILE.test(relPath) || !/\.[mc]?[jt]sx?$/.test(relPath)) return false
  return matches.some((m) => {
    if (m.dir !== "." && !relPath.startsWith(m.dir + "/")) return false
    try {
      return new RegExp(m.pattern).test(m.dir === "." ? relPath : relPath.slice(m.dir.length + 1))
    } catch {
      return false
    }
  })
}

export function discoverPlaywrightServedWorkspaces(
  repoRoot: string,
  workspaceDirs: string[],
): Array<{ testDir: string; workspace: string }> {
  const out: Array<{ testDir: string; workspace: string }> = []
  for (const ws of [".", ...workspaceDirs]) {
    let entries: string[]
    try {
      entries = readdirSync(path.join(repoRoot, ws))
    } catch {
      continue
    }
    for (const name of entries) {
      if (!PLAYWRIGHT_CONFIG.test(name)) continue
      const rel = ws === "." ? name : `${ws}/${name}`
      let code: string
      try {
        code = readFileSync(path.join(repoRoot, rel), "utf8")
      } catch {
        continue
      }
      let program: unknown
      try {
        program = parseSync(rel, code).program
      } catch {
        continue
      }
      const commands = webServerStrings(program)
      if (commands.length === 0) continue
      const testDirs = playwrightTestDirLiterals(rel, code).map((lit) =>
        path.posix.normalize(path.posix.join(ws, lit)).replace(/\/+$/, ""),
      )
      if (testDirs.length === 0) continue
      for (const target of workspaceDirs) {
        const local = ws === "." ? target : path.posix.relative(ws, target)
        const token = new RegExp(
          `(?:^|[\\s='"\`])(?:\\./)?${local.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/?(?:$|[\\s'"\`])`,
        )
        if (!commands.some((c) => token.test(c))) continue
        for (const testDir of testDirs) out.push({ testDir, workspace: target })
      }
    }
  }
  return out
}

function webServerStrings(program: unknown): string[] {
  const out: string[] = []
  const collect = (node: unknown): void => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) return node.forEach(collect)
    const obj = node as Record<string, unknown>
    if (obj.type === "Literal" && typeof obj.value === "string") out.push(obj.value)
    if (obj.type === "TemplateElement") {
      const v = obj.value as { cooked?: string } | undefined
      if (v?.cooked) out.push(v.cooked)
    }
    for (const [k, v] of Object.entries(obj)) if (k !== "start" && k !== "end") collect(v)
  }
  const find = (node: unknown): void => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) return node.forEach(find)
    const obj = node as Record<string, unknown>
    if (obj.type === "Property") {
      const key = obj.key as Record<string, unknown> | undefined
      if ((key?.type === "Identifier" ? key.name : key?.value) === "webServer") {
        collect(obj.value)
        return
      }
    }
    for (const [k, v] of Object.entries(obj)) if (k !== "start" && k !== "end") find(v)
  }
  find(program)
  return out
}

type AstNode = Record<string, unknown>

const DIRNAME_ARG = (n: AstNode | undefined): boolean =>
  (n?.type === "Identifier" && n.name === "__dirname") ||
  (n?.type === "MemberExpression" &&
    (n.object as AstNode | undefined)?.type === "MetaProperty" &&
    ((n.property as AstNode | undefined)?.name === "dirname" ||
      (n.property as AstNode | undefined)?.name === "dir"))

/** A path expression a config computes from literals: `join(__dirname, "e2e")`, `new URL("./e2e", import.meta.url)`, a const. */
function staticPath(
  node: AstNode | undefined,
  consts: Map<string, AstNode>,
  depth = 0,
): string | undefined {
  if (!node || depth > 8) return undefined
  if (node.type === "Literal" && typeof node.value === "string") return node.value
  if (node.type === "TemplateLiteral" && (node.expressions as unknown[]).length === 0)
    return ((node.quasis as AstNode[])[0]?.value as { cooked?: string } | undefined)?.cooked
  if (node.type === "Identifier" && typeof node.name === "string") {
    const init = consts.get(node.name)
    return init ? staticPath(init, consts, depth + 1) : undefined
  }
  if (node.type === "NewExpression" && (node.callee as AstNode).name === "URL") {
    const [first, second] = node.arguments as AstNode[]
    const isMetaUrl =
      second?.type === "MemberExpression" &&
      (second.object as AstNode).type === "MetaProperty" &&
      (second.property as AstNode).name === "url"
    return isMetaUrl ? staticPath(first, consts, depth + 1) : undefined
  }
  if (node.type === "CallExpression") {
    const callee = node.callee as AstNode
    const fn =
      callee.type === "Identifier"
        ? callee.name
        : callee.type === "MemberExpression"
          ? (callee.property as AstNode).name
          : undefined
    const args = node.arguments as AstNode[]
    if (fn === "fileURLToPath") return staticPath(args[0], consts, depth + 1)
    if (fn === "join" || fn === "resolve") {
      const parts = DIRNAME_ARG(args[0]) ? args.slice(1) : args
      const values = parts.map((a) => staticPath(a, consts, depth + 1))
      if (values.length === 0 || values.some((v) => v === undefined)) return undefined
      return path.posix.join(...(values as string[]))
    }
  }
  return undefined
}

function topLevelConsts(program: AstNode): Map<string, AstNode> {
  const consts = new Map<string, AstNode>()
  for (const stmt of (program.body as AstNode[]) ?? []) {
    const decl = stmt.type === "ExportNamedDeclaration" ? (stmt.declaration as AstNode) : stmt
    if (decl?.type !== "VariableDeclaration" || decl.kind !== "const") continue
    for (const d of decl.declarations as AstNode[]) {
      const id = d.id as AstNode
      if (id.type === "Identifier" && d.init) consts.set(String(id.name), d.init as AstNode)
    }
  }
  return consts
}

function configProperties(program: AstNode, key: string): AstNode[] {
  const out: AstNode[] = []
  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) return node.forEach(visit)
    const obj = node as AstNode
    if (obj.type === "Property") {
      const k = obj.key as AstNode | undefined
      if ((k?.type === "Identifier" ? k.name : k?.value) === key) out.push(obj.value as AstNode)
    }
    for (const [k, v] of Object.entries(obj)) if (k !== "start" && k !== "end") visit(v)
  }
  visit(program)
  return out
}

function parseConfig(relPath: string, code: string): AstNode | undefined {
  try {
    return parseSync(relPath, code).program as unknown as AstNode
  } catch {
    return undefined
  }
}

function playwrightTestDirLiterals(relPath: string, code: string): string[] {
  const program = parseConfig(relPath, code)
  if (!program) return []
  const consts = topLevelConsts(program)
  const out: string[] = []
  for (const value of configProperties(program, "testDir")) {
    const p = staticPath(value, consts)
    if (p !== undefined && !path.posix.isAbsolute(p)) out.push(p.replace(/^\.\//, ""))
  }
  return out
}

/** `testMatch` globs and regexes as regex sources, matched against paths relative to the testDir. */
function playwrightTestMatchPatterns(relPath: string, code: string): string[] {
  const program = parseConfig(relPath, code)
  if (!program) return []
  const consts = topLevelConsts(program)
  const out: string[] = []
  const add = (n: AstNode | undefined): void => {
    if (!n) return
    if (n.type === "ArrayExpression") return (n.elements as AstNode[]).forEach(add)
    const regex = n.regex as { pattern?: string } | undefined
    if (n.type === "Literal" && regex?.pattern) return void out.push(regex.pattern)
    const glob = staticPath(n, consts)
    if (glob) out.push(`(?:^|/)${globToRegexBody(glob.replace(/^\*\*\//, ""))}$`)
  }
  for (const value of configProperties(program, "testMatch")) add(value)
  return out
}

export function classifyFileKind(
  relPath: string,
  config: BlastRadiusConfig,
  e2eTestDirs: readonly string[] = [],
  e2eTestMatch: readonly E2eTestMatch[] = [],
): FileKind {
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
    /(^|\/)tests?\/e2e\/.*\.(spec|test)\.(ts|tsx|js|jsx|mts|mjs)$/.test(relPath) ||
    (TEST_FILE.test(relPath) && isUnder(relPath, e2eTestDirs)) ||
    matchesTestMatch(relPath, e2eTestMatch)
  ) {
    return "test_e2e"
  }
  if (
    config.testComponentPatterns.some((re) => re.test(relPath)) ||
    /\.spec\.(ts|tsx|js|jsx|mts|mjs)$/.test(relPath) ||
    /\/test\/component\//.test(relPath)
  ) {
    return "test_component"
  }
  if (
    config.testUnitPatterns.some((re) => re.test(relPath)) ||
    /\.test\.(ts|tsx|js|jsx|mts|mjs|cts|cjs)$/.test(relPath)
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

/** The `packages:` list of a pnpm-workspace.yaml; other top-level lists are not workspace globs. */
export function parsePnpmWorkspacePackages(yaml: string): string[] {
  const globs: string[] = []
  let inPackages = false
  for (const line of yaml.split("\n")) {
    if (/^\S/.test(line)) {
      inPackages = /^packages\s*:/.test(line)
      const inline = line.match(/^packages\s*:\s*\[(.*)\]/)
      if (inline)
        for (const g of inline[1]!.split(",")) globs.push(g.trim().replace(/^["']|["']$/g, ""))
      continue
    }
    if (!inPackages) continue
    const m = line.match(/^\s*-\s*["']?([^"'#]+?)["']?\s*(?:#.*)?$/)
    if (m) globs.push(m[1]!.trim())
  }
  return globs.filter(Boolean)
}

function parseWorkspaceGlobs(repoRoot: string): string[] {
  const globs = new Set<string>()
  const rootPkg = readJsonSafe(path.join(repoRoot, "package.json"))
  const ws = rootPkg?.workspaces
  if (Array.isArray(ws)) {
    for (const g of ws) if (typeof g === "string") globs.add(g)
  } else if (
    ws &&
    typeof ws === "object" &&
    Array.isArray((ws as Record<string, unknown>).packages)
  ) {
    for (const g of (ws as Record<string, unknown>).packages as unknown[]) {
      if (typeof g === "string") globs.add(g)
    }
  }
  const pnpmWsPath = path.join(repoRoot, "pnpm-workspace.yaml")
  if (existsSync(pnpmWsPath)) {
    for (const g of parsePnpmWorkspacePackages(readFileSync(pnpmWsPath, "utf8"))) globs.add(g)
  }
  if (globs.size === 0) {
    if (existsSync(path.join(repoRoot, "apps"))) globs.add("apps/*")
    if (existsSync(path.join(repoRoot, "packages"))) globs.add("packages/*")
  }
  return [...globs]
}

function workspaceGlobToRegex(glob: string): RegExp {
  const clean = glob.replace(/^\.\//, "").replace(/\/+$/, "")
  let re = ""
  const parts = clean.split("/")
  parts.forEach((part, i) => {
    const sep = i < parts.length - 1 ? "/" : ""
    if (part === "**") re += sep ? "(?:[^/]+/)*" : "(?:[^/]+(?:/[^/]+)*)?"
    else
      re +=
        part
          .replace(/[.+^${}()|[\]\\]/g, "\\$&")
          .replace(/\*/g, "[^/]*")
          .replace(/\?/g, "[^/]") + sep
  })
  return new RegExp(`^${re}$`)
}

const WORKSPACE_SKIP_DIRS = new Set([
  "node_modules",
  ".git",
  "dist",
  ".nuxt",
  ".output",
  "coverage",
])

/** Expands package-manager workspace globs (`*`, `**`, `!negation`) to dirs that hold a package.json. */
export function expandWorkspaceDirs(repoRoot: string, patterns: string[]): string[] {
  const positive = patterns.filter((p) => !p.startsWith("!")).map(workspaceGlobToRegex)
  const negative = patterns
    .filter((p) => p.startsWith("!"))
    .map((p) => workspaceGlobToRegex(p.slice(1)))
  const literalDepth = Math.max(
    0,
    ...patterns.map((p) => (p.includes("**") ? 8 : p.replace(/^!?\.\//, "").split("/").length)),
  )
  const dirs: string[] = []
  const walk = (rel: string, depth: number) => {
    if (depth > literalDepth) return
    let entries
    try {
      entries = readdirSync(path.join(repoRoot, rel), { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith(".") || WORKSPACE_SKIP_DIRS.has(e.name)) continue
      const child = rel ? `${rel}/${e.name}` : e.name
      if (
        positive.some((re) => re.test(child)) &&
        !negative.some((re) => re.test(child)) &&
        existsSync(path.join(repoRoot, child, "package.json"))
      )
        dirs.push(child)
      walk(child, depth + 1)
    }
  }
  walk("", 1)
  return dirs.sort()
}

/** Every export target per subpath, preferred conditions (`import`, `default`, `types`) first. */
function flattenExports(exp: unknown, out: Record<string, string[]>, prefix = "."): void {
  const leaves = (v: unknown): string[] => {
    if (typeof v === "string") return [v]
    if (!v || typeof v !== "object" || Array.isArray(v)) return []
    const obj = v as Record<string, unknown>
    const keys = Object.keys(obj).filter((k) => !k.startsWith("."))
    const ordered = [
      ...["import", "default", "types"].filter((k) => k in obj),
      ...keys.filter((k) => !["import", "default", "types"].includes(k)),
    ]
    return ordered.flatMap((k) => leaves(obj[k]))
  }
  if (exp && typeof exp === "object" && !Array.isArray(exp)) {
    const subpaths = Object.keys(exp).filter((k) => k.startsWith("."))
    if (subpaths.length > 0) {
      for (const k of subpaths) out[k] = leaves((exp as Record<string, unknown>)[k])
      return
    }
  }
  const all = leaves(exp)
  if (all.length > 0) out[prefix] = all
}

const SOURCE_TWIN = [".ts", ".tsx", ".mts", ".cts", ".vue"]

/** The first export target that exists in the checkout; built output (`dist/`) is usually absent. */
function pickExportTarget(absWs: string, targets: string[]): string | undefined {
  for (const t of targets) {
    if (t.includes("*")) return t
    const abs = path.join(absWs, t)
    if (existsSync(abs)) return t
    const stem = t.replace(/\.(?:[mc]?js|d\.[mc]?ts)$/, "")
    if (stem !== t && SOURCE_TWIN.some((ext) => existsSync(path.join(absWs, stem + ext)))) return t
  }
  return targets[0]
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
  e2eTestDirs: string[],
  e2eTestMatch: E2eTestMatch[],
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
        const kind = classifyFileKind(relPath, config, e2eTestDirs, e2eTestMatch)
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

export function nitroApiFileToRoute(relFromApi: string): {
  routePattern: string
  httpMethod: string
} {
  // e.g. "vehicles/[slug].get.ts" -> "/api/vehicles/:slug", method "GET"
  const noExt = relFromApi.replace(/\.(ts|js|mjs|cjs)$/, "")
  const methodMatch = noExt.match(/\.(get|post|put|patch|delete|head|options)$/i)
  const httpMethod = methodMatch ? methodMatch[1]!.toUpperCase() : "ANY"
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
    const exportTargets: Record<string, string[]> = {}
    flattenExports(pkg.exports, exportTargets)
    const exportsMap: Record<string, string> = {}
    for (const [sub, targets] of Object.entries(exportTargets)) {
      const target = pickExportTarget(path.join(absRoot, dir), targets)
      if (target) exportsMap[sub] = target
    }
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

  const e2eTestDirs = discoverPlaywrightTestDirs(absRoot, workspaceDirs)
  const e2eServedWorkspaces = discoverPlaywrightServedWorkspaces(absRoot, workspaceDirs)
  const e2eTestMatch = discoverPlaywrightTestMatch(absRoot, workspaceDirs)
  const files = walkRepoFiles(absRoot, config, workspaceDirs, e2eTestDirs, e2eTestMatch)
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
    e2eTestDirs,
    e2eServedWorkspaces,
    e2eTestMatch,
    classification: classificationKey(config),
  }
}
