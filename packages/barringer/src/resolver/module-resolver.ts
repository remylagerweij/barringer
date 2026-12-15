import { existsSync, realpathSync } from "node:fs"
import path from "node:path"
import { ResolverFactory } from "oxc-resolver"
import type { RepoTopology } from "../workspace/discovery.js"
import { toPosix } from "../workspace/discovery.js"

const RESOLVE_EXTS = [
  ".ts",
  ".tsx",
  ".mts",
  ".cts",
  ".vue",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".css",
  ".scss",
  ".json",
]

export class ModuleResolver {
  private readonly topology: RepoTopology
  private readonly realRoot: string
  private readonly resolversByWs = new Map<string, ResolverFactory>()
  private readonly cache = new Map<string, string | null>()

  constructor(topology: RepoTopology) {
    this.topology = topology
    let root = topology.repoRoot
    try {
      root = realpathSync(root)
    } catch {
      // ignore
    }
    this.realRoot = root
  }

  private getResolver(wsName: string): ResolverFactory {
    const existing = this.resolversByWs.get(wsName)
    if (existing) return existing

    const ws = this.topology.workspaces.get(wsName)
    const wsAbs = ws ? path.join(this.topology.repoRoot, ws.rootDir) : this.topology.repoRoot
    const tsconfigPath = path.join(wsAbs, "tsconfig.json")
    const hasTsconfig = existsSync(tsconfigPath)

    // Build Nuxt/standard aliases even if .nuxt/tsconfig.json has not been generated
    const alias: Record<string, string[]> = {}
    if (ws && ws.kind !== "root") {
      const appSubdir = path.join(wsAbs, "app")
      const srcBase = existsSync(appSubdir) ? appSubdir : wsAbs
      alias["~"] = [srcBase]
      alias["@"] = [srcBase]
      alias["~~"] = [wsAbs]
      alias["@@"] = [wsAbs]
    }

    const factory = new ResolverFactory({
      tsconfig: hasTsconfig ? { configFile: tsconfigPath, references: "auto" } : undefined,
      alias,
      extensions: RESOLVE_EXTS,
      extensionAlias: {
        ".js": [".ts", ".tsx", ".js", ".mjs"],
        ".mjs": [".mts", ".mjs"],
        ".cjs": [".cts", ".cjs"],
      },
      conditionNames: ["types", "import", "module", "default"],
      mainFields: ["module", "main", "types"],
      symlinks: true,
    })

    this.resolversByWs.set(wsName, factory)
    return factory
  }

  private resolveWorkspaceSpecifier(specifier: string): string | null {
    // Match exact package name or subpath export, e.g. "@lab/ui/stores/toast"
    let matchedPkg: string | null = null
    let subpath = "."
    for (const pkgName of this.topology.packageToWorkspace.keys()) {
      if (specifier === pkgName) {
        matchedPkg = pkgName
        subpath = "."
        break
      }
      if (specifier.startsWith(pkgName + "/")) {
        if (!matchedPkg || pkgName.length > matchedPkg.length) {
          matchedPkg = pkgName
          subpath = "./" + specifier.slice(pkgName.length + 1)
        }
      }
    }
    if (!matchedPkg) return null
    const wsDir = this.topology.packageToWorkspace.get(matchedPkg)!
    const wsInfo = this.topology.workspaces.get(wsDir)
    if (!wsInfo) return null

    const mapped = wsInfo.exportsMap[subpath]
    const candidates: string[] = []
    if (mapped) {
      candidates.push(path.posix.normalize(path.posix.join(wsDir, mapped)))
    } else if (subpath === ".") {
      candidates.push(
        path.posix.join(wsDir, "src/index.ts"),
        path.posix.join(wsDir, "index.ts"),
        path.posix.join(wsDir, "src/index.css"),
      )
    } else {
      const subClean = subpath.slice(2)
      candidates.push(path.posix.join(wsDir, subClean), path.posix.join(wsDir, "src", subClean))
    }

    for (const base of candidates) {
      if (this.topology.fileMap.has(base)) return base
      for (const ext of RESOLVE_EXTS) {
        if (this.topology.fileMap.has(base + ext)) return base + ext
        if (this.topology.fileMap.has(`${base}/index${ext}`)) return `${base}/index${ext}`
      }
    }
    return null
  }

  resolve(fromRelPath: string, fromWorkspace: string, specifier: string): string | null {
    const cacheKey = `${fromWorkspace}|${path.posix.dirname(fromRelPath)}|${specifier}`
    if (this.cache.has(cacheKey)) return this.cache.get(cacheKey)!

    let resolvedRel: string | null = null

    // 1. Direct workspace package resolution (works even without node_modules symlinks)
    if (
      !specifier.startsWith(".") &&
      !specifier.startsWith("/") &&
      !specifier.startsWith("~") &&
      !specifier.startsWith("@/")
    ) {
      resolvedRel = this.resolveWorkspaceSpecifier(specifier)
    }

    // 2. Fallback to oxc-resolver for relative paths, tsconfig paths, Nuxt ~/ @/ aliases, etc.
    if (!resolvedRel) {
      const fromAbs = path.join(this.topology.repoRoot, fromRelPath)
      const resolver = this.getResolver(fromWorkspace)
      const res = resolver.resolveFileSync(fromAbs, specifier)
      if (res.path) {
        const rel = toPosix(path.relative(this.realRoot, res.path))
        if (
          !rel.startsWith("..") &&
          !rel.includes("node_modules/") &&
          this.topology.fileMap.has(rel)
        ) {
          resolvedRel = rel
        }
      }
    }

    // 3. Fallback for ~/ or @/ in Nuxt if tsconfig didn't cover it
    if (!resolvedRel && (specifier.startsWith("~/") || specifier.startsWith("@/"))) {
      const ws = this.topology.workspaces.get(fromWorkspace)
      if (ws && ws.kind !== "root") {
        const sub = specifier.slice(2)
        const baseCandidates = [
          path.posix.join(ws.rootDir, "app", sub),
          path.posix.join(ws.rootDir, sub),
        ]
        for (const base of baseCandidates) {
          if (this.topology.fileMap.has(base)) {
            resolvedRel = base
            break
          }
          for (const ext of RESOLVE_EXTS) {
            if (this.topology.fileMap.has(base + ext)) {
              resolvedRel = base + ext
              break
            }
            if (this.topology.fileMap.has(`${base}/index${ext}`)) {
              resolvedRel = `${base}/index${ext}`
              break
            }
          }
          if (resolvedRel) break
        }
      }
    }

    this.cache.set(cacheKey, resolvedRel)
    return resolvedRel
  }

  clearCache(): void {
    this.cache.clear()
    for (const r of this.resolversByWs.values()) r.clearCache()
  }
}
