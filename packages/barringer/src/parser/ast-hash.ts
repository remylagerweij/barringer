import { createHash } from "node:crypto"

const STRIPPED_META_KEYS = new Set([
  "start",
  "end",
  "loc",
  "range",
  "raw",
  "extra",
  "comments",
  "leadingComments",
  "trailingComments",
  "innerComments",
])

const STRIPPED_TS_PROPS = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "implements",
  "declare",
  "accessibility",
  "readonly",
  "override",
  "definite",
  "optional",
  "importKind",
  "exportKind",
])

const TS_WRAPPER_TYPES = new Set([
  "ParenthesizedExpression",
  "TSAsExpression",
  "TSSatisfiesExpression",
  "TSNonNullExpression",
  "TSTypeAssertion",
  "TSInstantiationExpression",
])

const TS_ONLY_NODE_TYPES = new Set([
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
  "TSDeclareFunction",
  "TSTypeParameterDeclaration",
  "TSTypeParameterInstantiation",
  "TSModuleDeclaration",
  "TSImportEqualsDeclaration",
])

export function sha256Short(input: string): string {
  return createHash("sha256").update(input).digest("hex").slice(0, 16)
}

function isTsOnlyStatement(node: unknown): boolean {
  if (!node || typeof node !== "object") return false
  const obj = node as Record<string, unknown>
  const t = obj.type
  if (typeof t !== "string") return false
  if (TS_ONLY_NODE_TYPES.has(t)) return true
  if (obj.declare === true) return true
  if (t === "ImportDeclaration" && obj.importKind === "type") return true
  if (
    (t === "ExportNamedDeclaration" || t === "ExportAllDeclaration") &&
    obj.exportKind === "type"
  ) {
    return true
  }
  if (t === "TSEnumDeclaration" && obj.const === true) return true
  if (t === "ExportNamedDeclaration" && obj.declaration) {
    return isTsOnlyStatement(obj.declaration)
  }
  return false
}

function serializeAst(node: unknown, stripTypes: boolean, out: string[]): void {
  if (node === null || node === undefined) {
    out.push("null")
    return
  }
  if (typeof node === "bigint") {
    out.push(node.toString(), "n")
    return
  }
  if (typeof node !== "object") {
    out.push(JSON.stringify(node) ?? "undefined")
    return
  }
  if (node instanceof RegExp) {
    out.push(node.toString())
    return
  }
  if (Array.isArray(node)) {
    out.push("[")
    let first = true
    for (const item of node) {
      if (stripTypes && isTsOnlyStatement(item)) continue
      if (
        stripTypes &&
        item &&
        typeof item === "object" &&
        ((item as Record<string, unknown>).importKind === "type" ||
          (item as Record<string, unknown>).exportKind === "type")
      ) {
        continue
      }
      if (!first) out.push(",")
      first = false
      serializeAst(item, stripTypes, out)
    }
    out.push("]")
    return
  }

  let obj = node as Record<string, unknown>
  if (stripTypes) {
    while (typeof obj.type === "string" && TS_WRAPPER_TYPES.has(obj.type) && obj.expression) {
      obj = obj.expression as Record<string, unknown>
    }
    if (isTsOnlyStatement(obj)) {
      out.push("null")
      return
    }
  }

  out.push("{")
  const keys = Object.keys(obj).sort()
  let first = true
  for (const key of keys) {
    if (STRIPPED_META_KEYS.has(key)) continue
    if (stripTypes && STRIPPED_TS_PROPS.has(key)) continue
    const val = obj[key]
    if (val === undefined) continue
    if (!first) out.push(",")
    first = false
    out.push(key, ":")
    serializeAst(val, stripTypes, out)
  }
  out.push("}")
}

export function hashAstValue(node: unknown): string {
  const out: string[] = []
  serializeAst(node, true, out)
  return sha256Short(out.join(""))
}

export function hashAstType(node: unknown): string {
  const out: string[] = []
  serializeAst(node, false, out)
  return sha256Short(out.join(""))
}

/** Canonicalize Vue template AST (strips comments, locations, and trivial whitespace text nodes) */
function serializeVueTemplate(node: unknown, out: string[]): void {
  if (node === null || node === undefined) return
  if (typeof node === "bigint") {
    out.push(node.toString(), "n")
    return
  }
  if (typeof node !== "object") {
    out.push(JSON.stringify(node) ?? "undefined")
    return
  }
  if (node instanceof RegExp) {
    out.push(node.toString())
    return
  }
  if (Array.isArray(node)) {
    out.push("[")
    let first = true
    for (const item of node) {
      if (item && typeof item === "object") {
        const rec = item as Record<string, unknown>
        // NodeTypes.COMMENT === 3 in @vue/compiler-core
        if (rec.type === 3) continue
        // NodeTypes.TEXT === 2 with pure whitespace
        if (rec.type === 2 && typeof rec.content === "string" && rec.content.trim() === "") continue
      }
      if (!first) out.push(",")
      first = false
      serializeVueTemplate(item, out)
    }
    out.push("]")
    return
  }

  const obj = node as Record<string, unknown>
  if (obj.type === 3) return
  out.push("{")
  const keys = Object.keys(obj).sort()
  let first = true
  for (const key of keys) {
    if (
      key === "loc" ||
      key.endsWith("Loc") ||
      key === "source" ||
      key === "codegenNode" ||
      key === "helpers" ||
      key === "components" ||
      key === "directives" ||
      key === "hoists" ||
      key === "imports" ||
      key === "cached" ||
      key === "temps"
    ) {
      continue
    }
    const val = obj[key]
    if (val === undefined) continue
    if (!first) out.push(",")
    first = false
    out.push(key, ":")
    if (key === "content" && obj.type === 2 && typeof val === "string") {
      out.push(JSON.stringify(val.replace(/\s+/g, " ").trim()))
    } else {
      serializeVueTemplate(val, out)
    }
  }
  out.push("}")
}

export function hashVueTemplateAst(ast: unknown): string {
  if (!ast) return ""
  const out: string[] = []
  serializeVueTemplate(ast, out)
  return sha256Short(out.join(""))
}

export function normalizeCssAndHash(cssBlocks: string[]): string {
  if (cssBlocks.length === 0) return ""
  const normalized = cssBlocks
    .map((block) =>
      block
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\s+/g, " ")
        .replace(/\s*([{}:;,])\s*/g, "$1")
        .trim(),
    )
    .filter(Boolean)
    .join("\n")
  return normalized ? sha256Short(normalized) : ""
}
