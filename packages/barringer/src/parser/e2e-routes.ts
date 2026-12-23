import { parseSync } from "oxc-parser"

type Node = Record<string, unknown>

interface Unit {
  name: string
  file: ParsedE2eFile
  params: Set<string>
  /** Every identifier and property name mentioned, used to find the helpers this code reaches. */
  refs: Set<string>
  calls: Array<{ name: string; receiver: string; node: Node }>
  literals: Node[]
}

type Binding = { node: Node; pick: "value" | "element" | "unknown"; key?: string }

export interface ParsedE2eFile {
  path: string
  units: Unit[]
  /** Code that runs whenever the file is loaded. */
  root: Unit
  bindings: Map<string, Binding[]>
}

export interface E2eNavigation {
  /** Paths the spec opens or requests; `*` stands for a part only known at run time. */
  routes: string[]
  /** Other paths written in the spec, such as link targets. */
  mentioned: string[]
  /** The spec opens something whose path cannot be read from the source. */
  unresolved: boolean
}

interface Value {
  values: string[]
  params: Set<string>
  unknown: boolean
}

const FUNCTION_NODES = new Set([
  "FunctionDeclaration",
  "FunctionExpression",
  "ArrowFunctionExpression",
])
const UNWRAP_NODES = new Set([
  "AwaitExpression",
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSNonNullExpression",
  "TSSatisfiesExpression",
  "TSTypeAssertion",
  "ChainExpression",
])
const HTTP_METHODS = new Set(["get", "post", "put", "patch", "delete", "head", "fetch"])
const HTTP_RECEIVER = /request|api|client|context|ctx/i
const URL_ASSERTIONS = new Set(["waitForURL", "toHaveURL"])
const ITERATORS = new Set(["forEach", "map", "each", "flatMap", "filter", "find"])
const BASE_URL_NAME = /base|origin|host|url|server/i
const MAX_VALUES = 40

function isNode(value: unknown): value is Node {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function unwrap(node: Node): Node {
  let current = node
  while (UNWRAP_NODES.has(String(current.type))) {
    const inner = current.argument ?? current.expression
    if (!isNode(inner)) break
    current = inner
  }
  return current
}

function propertyName(node: unknown): string | null {
  if (!isNode(node)) return null
  if (node.type === "Identifier" || node.type === "PrivateIdentifier") return String(node.name)
  if (node.type === "Literal") return String(node.value)
  return null
}

function memberName(node: Node): string | null {
  return node.computed && isNode(node.property) && node.property.type !== "Literal"
    ? null
    : propertyName(node.property)
}

function patternNames(node: unknown, out: Set<string>): void {
  if (Array.isArray(node)) {
    for (const n of node) patternNames(n, out)
    return
  }
  if (!isNode(node)) return
  if (node.type === "Identifier") out.add(String(node.name))
  else if (node.type === "AssignmentPattern") patternNames(node.left, out)
  else if (node.type === "RestElement") patternNames(node.argument, out)
  else if (node.type === "ArrayPattern") patternNames(node.elements, out)
  else if (node.type === "ObjectPattern") {
    for (const p of node.properties as Node[]) patternNames(p.value ?? p, out)
  } else if (node.type === "TSParameterProperty") patternNames(node.parameter, out)
}

function children(node: Node): unknown[] {
  return Object.entries(node)
    .filter(([key]) => key !== "start" && key !== "end" && key !== "type")
    .map(([, value]) => value)
}

export function parseE2eFile(path: string, code: string): ParsedE2eFile | null {
  const parsed = parseSync(path, code)
  if (parsed.errors.length > 0) return null
  const bindings = new Map<string, Binding[]>()
  const file = { path, units: [], bindings } as unknown as ParsedE2eFile
  const makeUnit = (name: string, fn?: Node): Unit => {
    const params = new Set<string>()
    if (fn) patternNames(fn.params, params)
    return { name, file, params, refs: new Set(), calls: [], literals: [] }
  }
  file.root = makeUnit("")

  const bind = (target: unknown, node: Node, pick: Binding["pick"]) => {
    if (!isNode(target)) return
    const add = (name: string, binding: Binding) => {
      const list = bindings.get(name)
      if (list) list.push(binding)
      else bindings.set(name, [binding])
    }
    if (target.type === "Identifier") add(String(target.name), { node, pick })
    else if (target.type === "ObjectPattern") {
      for (const p of target.properties as Node[]) {
        const key = propertyName(p.key)
        const local = isNode(p.value) ? p.value : null
        if (key && local?.type === "Identifier") add(String(local.name), { node, pick, key })
        else {
          const names = new Set<string>()
          patternNames(p.value ?? p, names)
          for (const n of names) add(n, { node, pick: "unknown" })
        }
      }
    } else {
      const names = new Set<string>()
      patternNames(target, names)
      for (const n of names) add(n, { node, pick: "unknown" })
    }
  }

  const visit = (value: unknown, unit: Unit): void => {
    if (Array.isArray(value)) {
      for (const v of value) visit(v, unit)
      return
    }
    if (!isNode(value)) return
    const node = value
    const type = String(node.type)
    if (type.startsWith("TS") && !UNWRAP_NODES.has(type) && type !== "TSParameterProperty") return
    if (type === "ImportDeclaration") return

    const named = (nameNode: unknown, fnNode: unknown): boolean => {
      const name = propertyName(nameNode)
      if (!name || !isNode(fnNode) || !FUNCTION_NODES.has(String(fnNode.type))) return false
      const nested = makeUnit(name, fnNode)
      file.units.push(nested)
      visit(fnNode.params, nested)
      visit(fnNode.body, nested)
      return true
    }

    if (type === "FunctionDeclaration" && named(node.id, node)) return
    if (type === "MethodDefinition" || type === "PropertyDefinition" || type === "Property") {
      if (named(node.key, node.value)) return
      if (type === "Property" && node.shorthand) unit.refs.add(propertyName(node.key) ?? "")
      visit(node.value, unit)
      return
    }
    if (type === "VariableDeclarator") {
      if (named(node.id, node.init)) return
      if (isNode(node.init)) {
        bind(node.id, node.init, "value")
        const name = unit === file.root ? propertyName(node.id) : null
        if (name) {
          const constant = makeUnit(name)
          file.units.push(constant)
          visit(node.init, constant)
          return
        }
      }
      visit(node.init, unit)
      return
    }
    if (type === "AssignmentExpression" && isNode(node.right)) {
      bind(node.left, node.right, node.operator === "=" ? "value" : "unknown")
    }
    if (type === "ForOfStatement" && isNode(node.left) && isNode(node.right)) {
      const declared =
        node.left.type === "VariableDeclaration"
          ? (node.left.declarations as Node[])[0]?.id
          : node.left
      bind(declared, node.right, "element")
      visit(node.right, unit)
      visit(node.body, unit)
      return
    }
    if (type === "CallExpression" && isNode(node.callee)) {
      const callee = unwrap(node.callee)
      let name: string | null = null
      let receiver = ""
      if (callee.type === "Identifier") name = String(callee.name)
      else if (callee.type === "MemberExpression" && isNode(callee.object)) {
        name = memberName(callee)
        const object = unwrap(callee.object)
        receiver =
          (object.type === "MemberExpression" ? memberName(object) : propertyName(object)) ?? ""
        const callback = (node.arguments as Node[])[0]
        if (name && ITERATORS.has(name) && isNode(callback) && Array.isArray(callback.params))
          bind(callback.params[0], object, "element")
      } else if (callee.type === "CallExpression" && isNode(callee.callee)) {
        // test.each(cases)("title", (item) => …)
        const inner = unwrap(callee.callee)
        const table = (callee.arguments as Node[])[0]
        const callback = (node.arguments as Node[]).find((a) => Array.isArray(a.params))
        if (inner.type === "MemberExpression" && memberName(inner) === "each" && table && callback)
          bind((callback.params as unknown[])[0], table, "element")
      }
      if (name) unit.calls.push({ name, receiver, node })
    }
    if (type === "Identifier") unit.refs.add(String(node.name))
    if (type === "MemberExpression") unit.refs.add(memberName(node) ?? "")
    if (type === "Literal" || type === "TemplateLiteral") unit.literals.push(node)
    for (const child of children(node)) visit(child, unit)
  }
  visit((parsed.program as unknown as Node).body, file.root)
  return file
}

/** Turns a URL, glob or relative path into a route path; null when it opens no page of the app. */
function toPath(raw: string): string | null {
  let s = raw.trim()
  if (/^(?:about|data|blob|chrome|mailto|tel|javascript):/.test(s)) return null
  s = s.replace(/^https?:\/\/[^/?#]*/, "").replace(/^\*+(?=\/)/, "")
  s = s.split(/[?#]/)[0]!.replace(/^\.\//, "")
  // Nuxt serves a page's data beside it; the page produces both.
  s = s.replace(/\/_payload\.(?:json|js)$/, "")
  if (!s.startsWith("/")) s = `/${s}`
  return s.replace(/\*+/g, "*").replace(/(.)\/+$/, "$1")
}

function regexPath(source: string): string | null {
  const plain = source.replace(/^\^/, "").replace(/\\\//g, "/")
  const end = plain.endsWith("$")
  const body = end ? plain.slice(0, -1) : plain
  if (!/^\/[\w/-]*$/.test(body)) return null
  return end ? body : `${body}*`
}

/**
 * Finds the paths a spec opens, following the helpers it uses. `helpers` are the files the spec
 * imports, directly or not, that belong to the E2E suite.
 */
export function resolveE2eNavigation(spec: ParsedE2eFile, helpers: ParsedE2eFile[]): E2eNavigation {
  const files = [spec, ...helpers]
  const unitsByName = new Map<string, Unit[]>()
  for (const file of files) {
    for (const unit of file.units) {
      const list = unitsByName.get(unit.name)
      if (list) list.push(unit)
      else unitsByName.set(unit.name, [unit])
    }
  }

  const reached = new Set<Unit>(files.map((f) => f.root))
  const queue = [...reached]
  while (queue.length > 0) {
    for (const name of queue.pop()!.refs) {
      for (const unit of unitsByName.get(name) ?? []) {
        if (reached.has(unit)) continue
        reached.add(unit)
        queue.push(unit)
      }
    }
  }

  const bindingsFor = (name: string, file: ParsedE2eFile) =>
    file.bindings.get(name) ??
    files.flatMap((f) => (f === file ? [] : (f.bindings.get(name) ?? [])))

  /** The expressions a node can stand for; null when that is only known at run time. */
  const expand = (
    input: Node,
    unit: Unit,
    depth: number,
  ): { nodes: Node[]; params: Set<string>; complete: boolean } => {
    const node = unwrap(input)
    const none = { nodes: [], params: new Set<string>(), complete: false }
    if (depth > 8) return none
    const merge = (parts: Array<ReturnType<typeof expand>>) => ({
      nodes: parts.flatMap((p) => p.nodes),
      params: new Set(parts.flatMap((p) => [...p.params])),
      complete: parts.length > 0 && parts.every((p) => p.complete),
    })
    const elements = (of: ReturnType<typeof expand>) =>
      merge([
        ...of.nodes.map((n) =>
          n.type === "ArrayExpression"
            ? merge((n.elements as Node[]).filter(Boolean).map((e) => expand(e, unit, depth + 1)))
            : none,
        ),
        ...(of.complete ? [] : [{ ...none, params: of.params }]),
      ])
    const pick = (of: ReturnType<typeof expand>, key: string) =>
      merge([
        ...of.nodes.map((n) => {
          if (n.type !== "ObjectExpression") return none
          const hit = (n.properties as Node[]).find((p) => propertyName(p.key) === key)
          return isNode(hit?.value) ? expand(hit.value, unit, depth + 1) : none
        }),
        ...(of.complete ? [] : [{ ...none, params: of.params }]),
      ])

    if (node.type === "Identifier") {
      const name = String(node.name)
      if (unit.params.has(name)) return { nodes: [], params: new Set([name]), complete: false }
      return merge(
        bindingsFor(name, unit.file).map((b) => {
          if (b.pick === "unknown") return none
          let value = expand(b.node, unit, depth + 1)
          if (b.pick === "element") value = elements(value)
          return b.key ? pick(value, b.key) : value
        }),
      )
    }
    if (node.type === "MemberExpression" && isNode(node.object)) {
      const key = memberName(node)
      const object = expand(node.object, unit, depth + 1)
      return key ? pick(object, key) : elements(object)
    }
    if (node.type === "ConditionalExpression" || node.type === "LogicalExpression") {
      const sides =
        node.type === "ConditionalExpression"
          ? [node.consequent, node.alternate]
          : [node.left, node.right]
      return merge(sides.map((s) => expand(s as Node, unit, depth + 1)))
    }
    return { nodes: [node], params: new Set(), complete: true }
  }

  const mentionedParams = (node: unknown, unit: Unit, out: Set<string>): void => {
    if (Array.isArray(node)) for (const n of node) mentionedParams(n, unit, out)
    else if (isNode(node)) {
      if (node.type === "Identifier" && unit.params.has(String(node.name)))
        out.add(String(node.name))
      for (const child of children(node)) mentionedParams(child, unit, out)
    }
  }

  const evaluate = (input: Node, unit: Unit, depth = 0): Value => {
    const { nodes, params, complete } = expand(input, unit, depth)
    const out: Value = {
      values: [],
      params: new Set(params),
      unknown: !complete && params.size === 0,
    }
    const absorb = (v: Value) => {
      out.values.push(...v.values)
      for (const p of v.params) out.params.add(p)
      out.unknown ||= v.unknown
    }
    const concat = (parts: Array<string | Node>) => {
      let combos = [""]
      const inner = new Set<string>()
      let unknown = false
      parts.forEach((part, index) => {
        if (typeof part === "string") {
          combos = combos.map((c) => c + part)
          return
        }
        const value = evaluate(part, unit, depth + 1)
        const known = !value.unknown && value.params.size === 0 && value.values.length > 0
        if (known && combos.length * value.values.length <= MAX_VALUES) {
          combos = combos.flatMap((c) => value.values.map((v) => c + v))
          return
        }
        if (combos.every((c) => c === "")) {
          const leading = unwrap(part)
          const label =
            leading.type === "MemberExpression" ? memberName(leading) : propertyName(leading)
          const next = parts.slice(index + 1).find((p) => p !== "")
          const isBase =
            label !== null &&
            BASE_URL_NAME.test(label) &&
            typeof next === "string" &&
            next.startsWith("/")
          if (isBase) return
          for (const p of value.params) inner.add(p)
          unknown = value.params.size === 0
        }
        combos = combos.map((c) => `${c}*`)
      })
      if (inner.size > 0 || unknown) absorb({ values: [], params: inner, unknown })
      else absorb({ values: combos, params: new Set(), unknown: false })
    }

    for (const node of nodes) {
      if (depth > 8) absorb({ values: [], params: new Set(), unknown: true })
      else if (node.type === "Literal" && typeof node.value === "string")
        out.values.push(node.value)
      else if (node.type === "Literal" && typeof node.value === "number")
        out.values.push(String(node.value))
      else if (node.type === "TemplateLiteral") {
        const quasis = node.quasis as Array<{ value: { cooked: string | null } }>
        const expressions = node.expressions as Node[]
        concat(
          quasis.flatMap((q, i) => [
            q.value.cooked ?? "",
            ...(expressions[i] ? [expressions[i]] : []),
          ]),
        )
      } else if (node.type === "BinaryExpression" && node.operator === "+")
        concat([node.left as Node, node.right as Node])
      else if (
        node.type === "NewExpression" &&
        propertyName(node.callee) === "URL" &&
        isNode((node.arguments as unknown[])[0])
      )
        absorb(evaluate((node.arguments as Node[])[0]!, unit, depth + 1))
      else {
        const used = new Set<string>()
        mentionedParams(node, unit, used)
        absorb({ values: [], params: used, unknown: used.size === 0 })
      }
    }
    return out
  }

  const routes = new Set<string>()
  const mentioned = new Set<string>()
  let unresolved = false
  let openLinkClicks = 0
  let assertedUrls = 0
  const addRoute = (raw: string): boolean => {
    const route = toPath(raw)
    if (route) routes.add(route)
    return route !== null
  }

  /** Helpers that open the path they are given: whoever calls them decides the route. */
  const openers = new Set<Unit>()
  const called = new Set<string>()
  const useValue = (value: Value, unit: Unit, required: boolean) => {
    for (const v of value.values) addRoute(v)
    if (value.params.size > 0) {
      if (!openers.has(unit)) openers.add(unit)
      // A callback's own parameter is filled in by a caller outside the suite.
    } else if (value.unknown && required) unresolved = true
  }

  const isPath = (v: string) => /^(?:\/|https?:\/\/|\*+\/)/.test(v)
  for (const unit of reached) {
    for (const { name, receiver, node } of unit.calls) {
      const args = (node.arguments as Node[]).filter(isNode)
      const first = args[0]
      if (name === "goto") {
        if (first) useValue(evaluate(first, unit), unit, true)
        else if (!unitsByName.has("goto")) unresolved = true
      } else if (
        (name === "fetch" && receiver === "") ||
        name === "$fetch" ||
        (HTTP_METHODS.has(name) && HTTP_RECEIVER.test(receiver))
      ) {
        if (first) useValue(evaluate(first, unit), unit, true)
      } else if (URL_ASSERTIONS.has(name) && first) {
        const target = unwrap(first)
        const regex =
          target.type === "Literal" ? (target.regex as { pattern: string } | undefined) : undefined
        if (regex) {
          const route = regexPath(regex.pattern)
          if (route && addRoute(route)) assertedUrls++
        } else {
          const value = evaluate(first, unit)
          if (value.values.length > 0) assertedUrls++
          useValue(value, unit, false)
        }
      } else if (name === "click" || name === "tap" || name === "press") {
        const link = clickedLink(node)
        if (link === "") openLinkClicks++
        else if (link) addRoute(link)
      }
    }
    for (const literal of unit.literals) {
      const value = evaluate(literal, unit)
      for (const v of value.values) {
        if (!/^\/(?!\/)[^\s]*$/.test(v)) continue
        const route = toPath(v)
        if (route) mentioned.add(route)
      }
    }
  }

  for (let grew = true; grew;) {
    grew = false
    const names = new Set([...openers].map((u) => u.name))
    if (openers.has(spec.root)) unresolved = true
    for (const unit of reached) {
      for (const { name, node } of unit.calls) {
        if (!names.has(name)) continue
        called.add(name)
        const values = (node.arguments as Node[]).filter(isNode).map((a) => evaluate(a, unit))
        const paths = values.flatMap((v) => v.values).filter(isPath)
        if (paths.length > 0) {
          for (const p of paths) addRoute(p)
          continue
        }
        const forwards = values.some((v) => v.params.size > 0)
        if (!forwards) unresolved = true
        else if (!openers.has(unit)) {
          openers.add(unit)
          grew = true
        }
      }
    }
  }
  for (const unit of openers) if (!called.has(unit.name)) unresolved = true
  if (openLinkClicks > 0 && assertedUrls === 0) unresolved = true

  for (const r of routes) mentioned.delete(r)
  return { routes: [...routes].sort(), mentioned: [...mentioned].sort(), unresolved }
}

/** The path behind a clicked link: "" when it is a link to somewhere unknown, null for no link. */
function clickedLink(call: Node): string | null {
  let result: string | null = null
  const inspect = (value: unknown): void => {
    if (!isNode(value)) return
    const node = unwrap(value)
    if (node.type === "MemberExpression") inspect(node.object)
    if (node.type !== "CallExpression" || !isNode(node.callee)) return
    const callee = unwrap(node.callee)
    const name = callee.type === "MemberExpression" ? memberName(callee) : null
    const first = (node.arguments as Node[])[0]
    const text = isNode(first) && first.type === "Literal" ? String(first.value) : null
    if (name === "getByRole" && text === "link") result ??= ""
    if ((name === "locator" || name === "click") && text !== null) {
      const href = text.match(/href[*^$~|]?=\s*["']?([^"'\]]+)/)
      if (href?.[1]?.startsWith("/")) result = `${href[1]}*`
      else if (href || /(?:^|[\s>+~])a(?:[\s.[:#>]|$)/.test(text)) result ??= ""
    }
    inspect(callee)
  }
  inspect(call)
  return result
}

/** Whether opening `visited` can render the page or handler behind a route pattern. */
export function visitedRouteMatches(visited: string, pattern: string): boolean {
  const v = visited.split("/").filter(Boolean)
  const p = pattern.split("/").filter(Boolean)
  for (let i = 0; ; i++) {
    if (i === v.length) return p.slice(i).every((s) => /^:.*\*$/.test(s) || s.startsWith(":["))
    const seg = v[i]!
    // The unknown end of a path can hold any number of further segments, or none.
    const open = i === v.length - 1 && seg.endsWith("*")
    if (i === p.length) return open && seg === "*"
    const pat = p[i]!
    if (pat.startsWith(":") && pat.endsWith("*")) return true
    const matches =
      pat.includes(":") ||
      (seg.includes("*")
        ? new RegExp(
            `^${seg
              .split("*")
              .map((s) => s.replace(/[.+^$()|[\]\\{}?]/g, "\\$&"))
              .join(".*")}$`,
          ).test(pat)
        : seg === pat)
    if (!matches) return false
    if (open) return true
  }
}
