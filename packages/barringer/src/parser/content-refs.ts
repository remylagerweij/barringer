import path from "node:path"
import type { FileKind } from "../types.js"

const FS_CALLEES = new Set([
  "readFileSync",
  "readFile",
  "readdirSync",
  "readdir",
  "existsSync",
  "statSync",
  "stat",
  "lstatSync",
  "opendirSync",
  "createReadStream",
  "globSync",
  "glob",
  "fg",
  "sync",
  "fileURLToPath",
])

const MODULE_SOURCE_NODES = new Set([
  "ImportDeclaration",
  "ExportNamedDeclaration",
  "ExportAllDeclaration",
  "ImportExpression",
])

const REPO_PATH_LITERAL =
  /^(?:\.{1,2}\/|(?:apps|packages|src|app|server|public|shared|content|assets|test|tests|fixtures|scripts|supabase|db|prisma)\/)/

function isTestKind(kind: FileKind): boolean {
  return kind === "test_unit" || kind === "test_component" || kind === "test_e2e"
}

function stringValue(node: Record<string, unknown> | undefined): string | null {
  if (!node) return null
  if (node.type === "Literal" && typeof node.value === "string") return node.value
  if (node.type === "TemplateLiteral") {
    const quasis = node.quasis as Array<{ value: { cooked: string | null } }>
    const exprs = node.expressions as unknown[]
    if (exprs.length === 0) return quasis[0]?.value.cooked ?? null
    // `prefix/${x}` -> treat the static prefix as a directory dependency
    const head = quasis[0]?.value.cooked ?? ""
    const dir = head.slice(0, head.lastIndexOf("/") + 1)
    // `./${x}` names no directory; only a literal segment says what is read
    return /[^./]/.test(dir) ? `${dir}**` : null
  }
  return null
}

function collectStrings(node: unknown, out: string[]): void {
  if (!node || typeof node !== "object") return
  if (Array.isArray(node)) {
    for (const n of node) collectStrings(n, out)
    return
  }
  const obj = node as Record<string, unknown>
  const s = stringValue(obj)
  if (s !== null) {
    out.push(s)
    return
  }
  for (const key of Object.keys(obj)) {
    if (key === "start" || key === "end" || key === "type") continue
    collectStrings(obj[key], out)
  }
}

function calleeName(callee: Record<string, unknown> | undefined): string | null {
  if (!callee) return null
  if (callee.type === "Identifier") return String(callee.name)
  if (callee.type === "MemberExpression" || callee.type === "StaticMemberExpression") {
    const prop = callee.property as Record<string, unknown> | undefined
    if (prop?.type === "Identifier") return String(prop.name)
  }
  return null
}

function isImportMetaGlob(callee: Record<string, unknown> | undefined): boolean {
  if (!callee || (callee.type !== "MemberExpression" && callee.type !== "StaticMemberExpression"))
    return false
  const obj = callee.object as Record<string, unknown> | undefined
  const prop = callee.property as Record<string, unknown> | undefined
  return (
    obj?.type === "MetaProperty" &&
    prop?.type === "Identifier" &&
    /^glob(Eager)?$/.test(String(prop.name))
  )
}

/**
 * Collects path-like literals a file reads at runtime without importing them: `import.meta.glob`
 * patterns, `new URL(lit, import.meta.url)`, literal arguments of fs/path calls and, in test files,
 * any repo-relative path literal. Over-collecting only over-selects; missing one is a false negative.
 */
export function collectContentRefs(program: unknown, kind: FileKind): string[] {
  const refs = new Set<string>()
  const testFile = isTestKind(kind)

  const visit = (node: unknown): void => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) {
      for (const n of node) visit(n)
      return
    }
    const obj = node as Record<string, unknown>

    if (obj.type === "CallExpression") {
      const callee = obj.callee as Record<string, unknown> | undefined
      const args = (obj.arguments as unknown[]) ?? []
      if (isImportMetaGlob(callee)) {
        const lits: string[] = []
        collectStrings(args[0], lits)
        for (const l of lits) refs.add(l.startsWith("!") ? l.slice(1) : l)
      } else {
        const name = calleeName(callee)
        if (name === "join" || name === "resolve") {
          const parts = args
            .map((a) => stringValue(a as Record<string, unknown>))
            .filter((s): s is string => s !== null)
          if (parts.length > 0) refs.add(parts.join("/"))
        } else if (name && FS_CALLEES.has(name)) {
          const lits: string[] = []
          collectStrings(args, lits)
          for (const l of lits) if (!/\s/.test(l)) refs.add(l)
        }
      }
    }

    if (obj.type === "NewExpression") {
      const callee = obj.callee as Record<string, unknown> | undefined
      const args = (obj.arguments as unknown[]) ?? []
      if (callee?.type === "Identifier" && callee.name === "URL" && args.length >= 2) {
        const s = stringValue(args[0] as Record<string, unknown>)
        if (s) refs.add(s)
      }
    }

    if (testFile) {
      const s = obj.type === "Literal" || obj.type === "TemplateLiteral" ? stringValue(obj) : null
      if (s && REPO_PATH_LITERAL.test(s) && !/\s/.test(s)) refs.add(s)
    }

    // Import specifiers are graph edges with symbol precision, not content reads.
    const moduleSpecifier = MODULE_SOURCE_NODES.has(obj.type as string)
    for (const key of Object.keys(obj)) {
      if (key === "start" || key === "end" || key === "type") continue
      if (moduleSpecifier && key === "source") continue
      const v = obj[key]
      if (v && typeof v === "object") visit(v)
    }
  }

  visit(program)
  return [...refs].filter((r) => r.length > 1 && !r.startsWith("http") && !r.startsWith("node:"))
}

function escapeRe(s: string): string {
  return s.replace(/[.+^$()|[\]\\]/g, "\\$&")
}

/** Converts a glob (or plain path) to a regex body over posix repo-relative paths. */
export function globToRegexBody(glob: string): string {
  let out = ""
  let i = 0
  while (i < glob.length) {
    const c = glob[i]!
    if (c === "*") {
      if (glob[i + 1] === "*") {
        out += glob[i + 2] === "/" ? "(?:.*/)?" : ".*"
        i += glob[i + 2] === "/" ? 3 : 2
        continue
      }
      out += "[^/]*"
    } else if (c === "?") {
      out += "[^/]"
    } else if (c === "{") {
      const close = glob.indexOf("}", i)
      if (close > i) {
        out += `(?:${glob
          .slice(i + 1, close)
          .split(",")
          .map(escapeRe)
          .join("|")})`
        i = close + 1
        continue
      }
      out += "\\{"
    } else {
      out += escapeRe(c)
    }
    i++
  }
  return out
}

/**
 * Resolves a collected literal to regex sources over repo-relative paths. A literal is tried
 * against the file's directory, its workspace root and the repo root, because fs paths resolve
 * against the cwd the runner happens to use. A literal without an extension is a directory.
 */
export function contentRefPatterns(
  literal: string,
  fileRelPath: string,
  workspaceRoot: string,
  testFile = false,
): string[] {
  const cleaned = literal.split("?")[0]!.replace(/^\/+/, "")
  if (!cleaned) return []
  // A test handed its workspace or repo root (a snapshot of every package's API, a scan of all
  // sources) can read anything below it; for any other file such a literal is too broad to use.
  if (testFile && /^(?:\.\.?\/?)+$/.test(cleaned)) {
    const scope = path.posix
      .normalize(`${path.posix.dirname(fileRelPath)}/${cleaned}`)
      .replace(/\/+$/, "")
    if (scope === "." || scope === "") return ["^.*$"]
    if (scope === workspaceRoot) return [`^${globToRegexBody(scope)}/.*$`]
    return []
  }
  if (cleaned === "." || cleaned === "..") return []
  const bases = new Set<string>([
    path.posix.dirname(fileRelPath),
    workspaceRoot === "." ? "" : workspaceRoot,
    "",
  ])
  const out = new Set<string>()
  for (const base of bases) {
    const joined = path.posix.normalize(base ? `${base}/${cleaned}` : cleaned).replace(/\/+$/, "")
    // The repo root itself, or outside it, says nothing about which files are read.
    if (joined.startsWith("..") || joined === "." || joined === "") continue
    // A glob in the first segment (`**`, `*.ts`) at the repo root would match the whole repo.
    if (/[*?{]/.test(joined.split("/")[0]!)) continue
    const isGlob = /[*?{]/.test(joined)
    const looksLikeFile = /\.[A-Za-z0-9]+$/.test(path.posix.basename(joined))
    const body = globToRegexBody(joined.replace(/\/+$/, ""))
    out.add(isGlob || looksLikeFile ? `^${body}$` : `^${body}(?:/.*)?$`)
  }
  return [...out]
}
