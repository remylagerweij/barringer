import { readFileSync } from "node:fs"
import path from "node:path"
import type { RepoTopology } from "../workspace/discovery.js"

interface FileRecord {
  id: number
  path: string
  kind: string
}

interface ContentRef {
  filePath: string
  re: RegExp
}

interface DataReaderInputs {
  absRoot: string
  topology: RepoTopology
  fileByPath: Map<string, FileRecord>
  fileById: Map<number, FileRecord>
  contentRefs: ContentRef[]
  /** Paths read by the test runner's own process, by the config that reads them. */
  runnerRefs: Array<{ re: RegExp; source: string }>
  importTargets: () => Map<number, Set<number>>
}

// Nuxt, Nitro and their modules serve or bundle these without any reference in the code.
const FRAMEWORK_DIR =
  /^(?:app\/)?(?:public|assets|content|i18n|locales)\/|^server\/(?:assets|public)\/|(?:^|\/)locales\//
const TEXT_FILE = /\.(?:[mc]?[jt]sx?|vue|s?css|html|ya?ml|toml|json|sh|py)$/
const ENTRY_SCRIPT =
  /^(?:pre|post)?(?:build|test|dev|start|preview|install|prepare|typecheck)(?::|$)|^(?:pre|post)/

function scriptsRunByTests(absRoot: string, topology: RepoTopology): string {
  const all = new Map<string, string>()
  for (const file of topology.files) {
    if (path.posix.basename(file.relPath) !== "package.json") continue
    try {
      const pkg = JSON.parse(readFileSync(path.join(absRoot, file.relPath), "utf8")) as {
        scripts?: Record<string, string>
      }
      for (const [name, command] of Object.entries(pkg.scripts ?? {}))
        all.set(name, `${all.get(name) ?? ""}\n${command}`)
    } catch {
      continue
    }
  }
  const reached = new Set([...all.keys()].filter((name) => ENTRY_SCRIPT.test(name)))
  for (const name of reached) {
    for (const other of all.keys())
      if (!reached.has(other) && all.get(name)!.includes(other)) reached.add(other)
  }
  return [...reached].map((name) => all.get(name)).join("\n")
}

/** The test that owns a Vitest or Jest snapshot file. */
export function snapshotOwner(rel: string): string | null {
  const match = rel.match(/^(.*?)\/?__snapshots__\/([^/]+)\.snap$/)
  if (!match) return null
  return match[1] ? `${match[1]}/${match[2]}` : match[2]!
}

/**
 * Finds everything that reads a data file, or null when a reader could be missing: nothing reads
 * it, a framework picks it up by location, or some file names it without a read that is understood.
 */
export function createDataReaderLookup(inputs: DataReaderInputs): (rel: string) => string[] | null {
  const { absRoot, topology, fileByPath, fileById, contentRefs, runnerRefs } = inputs
  let texts: Array<{ path: string; text: string }> | undefined
  let importers: Map<number, Set<number>> | undefined
  let testScripts: string | undefined

  const load = () => {
    texts ??= topology.files
      .filter((f) => TEXT_FILE.test(f.relPath) && (f.kind !== "other" || f.size < 200_000))
      .map((f) => {
        try {
          return { path: f.relPath, text: readFileSync(f.absPath, "utf8") }
        } catch {
          return { path: f.relPath, text: "" }
        }
      })
    return texts
  }
  const importersOf = (id: number) => {
    if (!importers) {
      importers = new Map()
      for (const [src, targets] of inputs.importTargets()) {
        for (const dst of targets) {
          const set = importers.get(dst)
          if (set) set.add(src)
          else importers.set(dst, new Set([src]))
        }
      }
    }
    return importers.get(id) ?? new Set<number>()
  }
  /** A maintenance script that no code imports and no build or test command runs. */
  const isManualScript = (rel: string) => {
    if (!/(?:^|\/)scripts\//.test(rel)) return false
    const rec = fileByPath.get(rel)
    if (!rec || rec.kind !== "source" || importersOf(rec.id).size > 0) return false
    testScripts ??= scriptsRunByTests(absRoot, topology)
    return !testScripts.includes(path.posix.basename(rel, path.posix.extname(rel)))
  }

  return (rel) => {
    const owner = snapshotOwner(rel)
    if (owner) return fileByPath.has(owner) ? [owner] : null

    const ws = [...topology.workspaces.values()]
      .filter((w) => w.rootDir !== "." && rel.startsWith(`${w.rootDir}/`))
      .sort((a, b) => b.rootDir.length - a.rootDir.length)[0]
    if (!ws || FRAMEWORK_DIR.test(rel.slice(ws.rootDir.length + 1))) return null

    // A read of the whole workspace says nothing about who uses this file in particular.
    const isNarrow = (re: RegExp) => !re.test(`${ws.rootDir}/package.json`)
    const readers = new Set<string>()
    for (const ref of contentRefs)
      if (ref.filePath !== rel && isNarrow(ref.re) && ref.re.test(rel)) readers.add(ref.filePath)
    const rec = fileByPath.get(rel)
    if (rec) for (const id of importersOf(rec.id)) readers.add(fileById.get(id)!.path)
    if (readers.size === 0) return null
    const understood = new Set(readers)
    for (const ref of runnerRefs)
      if (isNarrow(ref.re) && ref.re.test(rel)) understood.add(ref.source)
    for (const reader of readers) if (fileByPath.get(reader)?.kind === "config") return null

    const name = path.posix.basename(rel)
    const dir = path.posix.dirname(rel).split("/").slice(-2).join("/")
    for (const file of load()) {
      if (file.path === rel || understood.has(file.path)) continue
      if (!mentions(file.text, name) && !mentions(file.text, dir)) continue
      if (isManualScript(file.path)) continue
      return null
    }
    return [...readers]
  }
}

function mentions(text: string, token: string): boolean {
  for (let at = text.indexOf(token); at !== -1; at = text.indexOf(token, at + 1)) {
    const before = text[at - 1] ?? ""
    const after = text[at + token.length] ?? ""
    if (!/[\w-]/.test(before) && !/[\w-]/.test(after)) return true
  }
  return false
}
