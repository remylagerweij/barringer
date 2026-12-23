import { readFileSync } from "node:fs"
import path from "node:path"
import {
  parseE2eFile,
  resolveE2eNavigation,
  type E2eNavigation,
  type ParsedE2eFile,
} from "../parser/e2e-routes.js"

interface FileRecord {
  id: number
  path: string
  kind: string
  workspace: string
}

interface PageRecord {
  routePattern: string
  kind: "page" | "api"
  fileId: number
  filePath: string
  workspace: string
}

function read(absRoot: string, rel: string): string | null {
  try {
    return readFileSync(path.join(absRoot, rel), "utf8")
  } catch {
    return null
  }
}

/** Resolves what each spec opens; a spec that cannot be parsed counts as unresolved. */
export function createE2eNavigator(
  absRoot: string,
  fileById: Map<number, FileRecord>,
  importTargets: Map<number, Set<number>>,
): (specFileId: number) => E2eNavigation {
  const parsed = new Map<number, ParsedE2eFile | null>()
  const load = (id: number, isSpec: boolean): ParsedE2eFile | null => {
    if (parsed.has(id)) return parsed.get(id)!
    const rec = fileById.get(id)
    const code = rec && /\.[mc]?[jt]sx?$/.test(rec.path) ? read(absRoot, rec.path) : null
    // Application code a spec imports (types, constants) does not drive the browser.
    const file =
      rec && code !== null && (isSpec || /playwright/.test(code))
        ? parseE2eFile(rec.path, code)
        : null
    parsed.set(id, file)
    return file
  }
  return (specFileId) => {
    const spec = load(specFileId, true)
    if (!spec) return { routes: [], mentioned: [], unresolved: true }
    const helpers: ParsedE2eFile[] = []
    const seen = new Set([specFileId])
    const queue = [specFileId]
    while (queue.length > 0) {
      for (const id of importTargets.get(queue.pop()!) ?? []) {
        if (seen.has(id)) continue
        seen.add(id)
        const helper = load(id, false)
        if (!helper) continue
        helpers.push(helper)
        queue.push(id)
      }
    }
    return resolveE2eNavigation(spec, helpers)
  }
}

const RENDER_SHELL =
  /^(?:app\/)?(?:(?:app|error)\.vue$|router\.options\.[jt]s$|plugins\/|middleware\/.*\.global\.[mc]?[jt]s$|layouts\/default\.vue$)/
const SERVER_SHELL = /^server\/(?:middleware|plugins)\//
const NAMED_SHELL = /^(?:app\/)?(?:layouts|middleware)\/(.+)\.(?:vue|[mc]?[jt]s)$/

export interface ShellImpact {
  /** Workspaces where every rendered page is affected, and where every request is. */
  render: Set<string>
  server: Set<string>
  /** Pages affected by a layout or middleware they name. */
  pages: Set<number>
}

/**
 * No import links a page to the app shell around it, so an impacted `app.vue`, plugin, layout or
 * middleware reaches the pages it wraps here instead of through the graph.
 */
export function collectShellImpact(
  absRoot: string,
  impacted: Iterable<FileRecord>,
  pages: PageRecord[],
  dependents: (workspace: string) => string[],
): ShellImpact {
  const out: ShellImpact = { render: new Set(), server: new Set(), pages: new Set() }
  const text = new Map<string, string | null>()
  const contents = (rel: string) => {
    if (!text.has(rel)) text.set(rel, read(absRoot, rel))
    return text.get(rel)!
  }
  for (const file of impacted) {
    if (file.kind !== "source" && file.kind !== "vue") continue
    const rel = file.workspace === "." ? file.path : file.path.slice(file.workspace.length + 1)
    const scopes = () => dependents(file.workspace)
    if (SERVER_SHELL.test(rel)) for (const ws of scopes()) out.server.add(ws)
    else if (RENDER_SHELL.test(rel)) for (const ws of scopes()) out.render.add(ws)
    else {
      const named = rel.match(NAMED_SHELL)?.[1]
      if (!named) continue
      const name = named.replace(/^\d+\./, "").replace(/\//g, "-")
      const quoted = new RegExp(`["'\`]${name.replace(/[^\w-]/g, "\\$&")}["'\`]`)
      for (const ws of scopes()) {
        const users = pages.filter(
          (p) => p.kind === "page" && p.workspace === ws && quoted.test(contents(p.filePath) ?? ""),
        )
        const config = ["ts", "js", "mjs"].some((ext) =>
          quoted.test(contents(`${ws}/nuxt.config.${ext}`) ?? ""),
        )
        if (users.length === 0 || config) out.render.add(ws)
        else for (const p of users) out.pages.add(p.fileId)
      }
    }
  }
  return out
}

/** Adds the pages nested under an affected parent page, which renders around them. */
export function withNestedPages(affected: Set<number>, pages: PageRecord[]): Set<number> {
  const byPath = new Map(pages.filter((p) => p.kind === "page").map((p) => [p.filePath, p.fileId]))
  const out = new Set(affected)
  for (const [filePath, id] of byPath) {
    for (let dir = path.posix.dirname(filePath); dir.includes("/"); dir = path.posix.dirname(dir)) {
      const parent = byPath.get(`${dir}.vue`)
      if (parent !== undefined && affected.has(parent)) out.add(id)
    }
  }
  return out
}
