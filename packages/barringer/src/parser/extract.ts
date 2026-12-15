import path from "node:path"
import { parse as parseSfc } from "@vue/compiler-sfc"
import { parseSync } from "oxc-parser"
import type { AutoImportEntry, EdgeKind, FileKind, ParseStatus } from "../types.js"
import {
  hashAstType,
  hashAstValue,
  hashVueTemplateAst,
  normalizeCssAndHash,
  sha256Short,
} from "./ast-hash.js"
import { collectContentRefs } from "./content-refs.js"
import { extractPrismaFacts } from "./prisma.js"

export interface ExtractedSymbol {
  name: string
  kind: string
  valueHash: string
  typeHash: string
  styleHash: string
  isExported: boolean
}

export interface ExtractedImport {
  specifier: string
  importedName: string // "default", "*", "__side_effect__", or named export
  localName: string
  isTypeOnly: boolean
  isSideEffectOnly: boolean
  usedBySymbols: string[]
  usedInTypesBySymbols: string[]
  edgeKindHint?: EdgeKind
}

export interface ExtractedReexport {
  specifier: string
  importName: string // "*" or named or "default"
  exportName: string // "*" or exported name
  isTypeOnly: boolean
}

export interface ExtractedMock {
  specifier: string
  isPartial: boolean
}

export interface ExtractedE2eMeta {
  visitedRoutes: string[]
  mockedApiRoutes: string[]
  liveApiRoutes: string[]
  tags: string[]
}

export interface ExtractedFileFacts {
  relPath: string
  parseStatus: ParseStatus
  hasDynamicImport: boolean
  symbols: ExtractedSymbol[]
  intraEdges: Array<{ fromSymbol: string; toSymbol: string }>
  imports: ExtractedImport[]
  reexports: ExtractedReexport[]
  autoImportRefs: Array<{
    fromSymbol: string
    entry: AutoImportEntry
    edgeKind: EdgeKind
  }>
  provideInjectRefs: Array<{ fromSymbol: string; key: string }>
  prismaModelRefs: Array<{ fromSymbol: string; modelName: string }>
  apiCalls: Array<{ fromSymbol: string; route: string }>
  mocks: ExtractedMock[]
  cssImports: string[]
  usesCssVars: boolean
  hasStyleBlock: boolean
  e2eMeta?: ExtractedE2eMeta
  contentRefs: string[]
}

const TYPE_NODE_TYPES = new Set([
  "TSInterfaceDeclaration",
  "TSTypeAliasDeclaration",
  "TSDeclareFunction",
  "TSTypeReference",
  "TSTypeQuery",
  "TSExpressionWithTypeArguments",
  "TSTypeLiteral",
  "TSFunctionType",
  "TSConstructorType",
  "TSTupleType",
  "TSUnionType",
  "TSIntersectionType",
  "TSArrayType",
  "TSTypeOperator",
  "TSIndexedAccessType",
  "TSMappedType",
  "TSConditionalType",
  "TSInferType",
  "TSTypePredicate",
  "TSTypeParameterDeclaration",
  "TSTypeParameterInstantiation",
  "TSImportType",
])

const TYPE_PROP_KEYS = new Set([
  "typeAnnotation",
  "returnType",
  "typeParameters",
  "typeArguments",
  "implements",
  "superTypeParameters",
  "superTypeArguments",
])

interface IdUsage {
  valueRefs: Set<string>
  typeRefs: Set<string>
}

function collectPatternNames(node: unknown, out: Set<string>): void {
  if (!node || typeof node !== "object") return
  const obj = node as Record<string, unknown>
  switch (obj.type) {
    case "Identifier":
      if (typeof obj.name === "string") out.add(obj.name)
      break
    case "ObjectPattern":
      if (Array.isArray(obj.properties)) {
        for (const p of obj.properties) {
          if (p && typeof p === "object") {
            const prop = p as Record<string, unknown>
            if (prop.type === "RestElement") collectPatternNames(prop.argument, out)
            else collectPatternNames(prop.value, out)
          }
        }
      }
      break
    case "ArrayPattern":
      if (Array.isArray(obj.elements)) {
        for (const el of obj.elements) collectPatternNames(el, out)
      }
      break
    case "RestElement":
      collectPatternNames(obj.argument, out)
      break
    case "AssignmentPattern":
      collectPatternNames(obj.left, out)
      break
  }
}

function collectIdentifierUsages(node: unknown, usage: IdUsage, inTypeContext = false): void {
  if (!node || typeof node !== "object") return
  if (Array.isArray(node)) {
    for (const item of node) collectIdentifierUsages(item, usage, inTypeContext)
    return
  }
  const obj = node as Record<string, unknown>
  const t = typeof obj.type === "string" ? obj.type : ""

  const nextInType = inTypeContext || TYPE_NODE_TYPES.has(t)

  if (t === "Identifier" && typeof obj.name === "string") {
    if (nextInType) usage.typeRefs.add(obj.name)
    else usage.valueRefs.add(obj.name)
    if (obj.typeAnnotation) {
      collectIdentifierUsages(obj.typeAnnotation, usage, true)
    }
    return
  }

  // Skip non-computed property keys in MemberExpression/Property/MethodDefinition
  if (t === "MemberExpression" || t === "OptionalMemberExpression") {
    collectIdentifierUsages(obj.object, usage, nextInType)
    if (obj.computed === true) {
      collectIdentifierUsages(obj.property, usage, nextInType)
    }
    return
  }
  if (t === "Property" || t === "MethodDefinition" || t === "PropertyDefinition") {
    if (obj.computed === true) collectIdentifierUsages(obj.key, usage, nextInType)
    collectIdentifierUsages(obj.value, usage, nextInType)
    collectIdentifierUsages(obj.typeAnnotation, usage, true)
    return
  }
  if (t === "TSQualifiedName") {
    collectIdentifierUsages(obj.left, usage, true)
    return
  }

  // Type assertions / satisfies: expression is value, typeAnnotation is type
  if (t === "TSAsExpression" || t === "TSSatisfiesExpression" || t === "TSTypeAssertion") {
    collectIdentifierUsages(obj.expression, usage, inTypeContext)
    collectIdentifierUsages(obj.typeAnnotation, usage, true)
    return
  }

  for (const [k, v] of Object.entries(obj)) {
    if (k === "start" || k === "end" || k === "type" || k === "loc" || k === "range") continue
    const propTypeCtx = nextInType || TYPE_PROP_KEYS.has(k)
    collectIdentifierUsages(v, usage, propTypeCtx)
  }
}

function containsIdentifier(node: unknown, targetNames: Set<string>): boolean {
  if (!node || typeof node !== "object") return false
  if (Array.isArray(node)) return node.some((item) => containsIdentifier(item, targetNames))
  const obj = node as Record<string, unknown>
  if (obj.type === "Identifier" && typeof obj.name === "string" && targetNames.has(obj.name)) {
    return true
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k === "start" || k === "end" || k === "loc" || k === "range") continue
    if (v && typeof v === "object" && containsIdentifier(v, targetNames)) return true
  }
  return false
}

function extractApiRouteFromCall(node: Record<string, unknown>): string | null {
  const callee = node.callee as Record<string, unknown> | undefined
  if (!callee) return null
  let fnName = ""
  if (callee.type === "Identifier") fnName = String(callee.name)
  else if (
    callee.type === "MemberExpression" &&
    callee.property &&
    (callee.property as Record<string, unknown>).type === "Identifier"
  ) {
    fnName = String((callee.property as Record<string, unknown>).name)
  }
  if (
    fnName !== "$fetch" &&
    fnName !== "useFetch" &&
    fnName !== "useLazyFetch" &&
    fnName !== "fetch"
  ) {
    return null
  }
  const args = node.arguments as unknown[] | undefined
  if (!args || args.length === 0) return null
  const first = args[0] as Record<string, unknown> | undefined
  if (!first) return null
  if (
    first.type === "Literal" &&
    typeof first.value === "string" &&
    first.value.startsWith("/api/")
  ) {
    return first.value.split("?")[0]!
  }
  if (first.type === "TemplateLiteral" && Array.isArray(first.quasis) && first.quasis.length > 0) {
    const parts = (first.quasis as Array<Record<string, unknown>>).map((q) => {
      const val = q.value as Record<string, unknown> | undefined
      return typeof val?.cooked === "string"
        ? val.cooked
        : typeof val?.raw === "string"
          ? val.raw
          : ""
    })
    const joined = parts.join(":param").split("?")[0]!
    if (joined.startsWith("/api/")) return joined
  }
  return null
}

function normalizeE2eRoutePattern(raw: string): string {
  // Turn "**/api/dealers*" -> "/api/dealers", "http://x/api/foo?a=1" -> "/api/foo", "/checkout?x=1" -> "/checkout"
  let s = raw.trim()
  if (s.startsWith("http://") || s.startsWith("https://")) {
    try {
      s = new URL(s).pathname
    } catch {
      // keep raw
    }
  }
  const starIdx = s.indexOf("/api/")
  if (starIdx >= 0) {
    s = s.slice(starIdx)
  }
  s = s.split("?")[0]!.split("#")[0]!.replace(/\*+$/, "")
  if (!s.startsWith("/")) s = "/" + s
  return s === "" ? "/" : s
}

const PRISMA_DELEGATE_METHODS = new Set([
  "findMany",
  "findFirst",
  "findFirstOrThrow",
  "findUnique",
  "findUniqueOrThrow",
  "create",
  "createMany",
  "createManyAndReturn",
  "update",
  "updateMany",
  "delete",
  "deleteMany",
  "upsert",
  "count",
  "aggregate",
  "groupBy",
])

const PRISMA_CLIENT_NAMES = new Set(["prisma", "db", "tx", "client", "prismaClient"])

interface SpecialCallCollectors {
  mocks: ExtractedMock[]
  apiCalls: Array<{ fromSymbol: string; route: string }>
  provides: Array<{ key: string; valueHash: string; typeHash: string }>
  injects: Array<{ fromSymbol: string; key: string }>
  prismaRefs: Array<{ fromSymbol: string; modelName: string }>
  cjsRequires: Array<{ fromSymbol: string; specifier: string }>
  staticDynImports: Array<{ fromSymbol: string; specifier: string }>
  e2eTracker?: {
    visitedRoutes: Set<string>
    mockedApiRoutes: Set<string>
    liveApiRoutes: Set<string>
    tags: Set<string>
  }
}

function extractSpecialCalls(node: unknown, fromSymbol: string, col: SpecialCallCollectors): void {
  if (!node || typeof node !== "object") return
  if (Array.isArray(node)) {
    for (const item of node) extractSpecialCalls(item, fromSymbol, col)
    return
  }
  const obj = node as Record<string, unknown>

  if (obj.type === "ImportExpression") {
    const src = obj.source as Record<string, unknown> | undefined
    if (src?.type === "Literal" && typeof src.value === "string") {
      col.staticDynImports.push({ fromSymbol, specifier: src.value })
    }
  }

  if (obj.type === "CallExpression") {
    const api = extractApiRouteFromCall(obj)
    if (api) {
      col.apiCalls.push({ fromSymbol, route: api })
      if (col.e2eTracker) col.e2eTracker.liveApiRoutes.add(api)
    }

    const callee = obj.callee as Record<string, unknown> | undefined
    const args = (obj.arguments as unknown[]) ?? []

    // CommonJS require("./foo")
    if (callee?.type === "Identifier" && callee.name === "require" && args[0]) {
      const first = args[0] as Record<string, unknown>
      if (first.type === "Literal" && typeof first.value === "string") {
        col.cjsRequires.push({ fromSymbol, specifier: first.value })
      }
    }

    // Vue provide("key", value) / inject("key")
    if (callee?.type === "Identifier" && callee.name === "provide" && args[0]) {
      const first = args[0] as Record<string, unknown>
      if (first.type === "Literal" && typeof first.value === "string") {
        const valNode = args[1] ?? first
        col.provides.push({
          key: first.value,
          valueHash: hashAstValue(valNode),
          typeHash: hashAstType(valNode),
        })
      }
    } else if (callee?.type === "Identifier" && callee.name === "inject" && args[0]) {
      const first = args[0] as Record<string, unknown>
      if (first.type === "Literal" && typeof first.value === "string") {
        col.injects.push({ fromSymbol, key: first.value })
      }
    }

    // Prisma delegate calls: prisma.<model>.findMany(...) / ctx.prisma.<model>.findMany(...)
    if (
      callee?.type === "MemberExpression" &&
      callee.property &&
      (callee.property as Record<string, unknown>).type === "Identifier" &&
      PRISMA_DELEGATE_METHODS.has(String((callee.property as Record<string, unknown>).name)) &&
      callee.object &&
      (callee.object as Record<string, unknown>).type === "MemberExpression"
    ) {
      const modelMem = callee.object as Record<string, unknown>
      const modelProp = modelMem.property as Record<string, unknown> | undefined
      const rootObj = modelMem.object as Record<string, unknown> | undefined
      let rootName = ""
      if (rootObj?.type === "Identifier") rootName = String(rootObj.name)
      else if (
        rootObj?.type === "MemberExpression" &&
        (rootObj.property as Record<string, unknown> | undefined)?.type === "Identifier"
      ) {
        rootName = String((rootObj.property as Record<string, unknown>).name)
      }
      if (
        modelProp?.type === "Identifier" &&
        typeof modelProp.name === "string" &&
        (PRISMA_CLIENT_NAMES.has(rootName) || rootName.toLowerCase().includes("prisma"))
      ) {
        const rawModel = modelProp.name
        const pascalModel = rawModel.charAt(0).toUpperCase() + rawModel.slice(1)
        col.prismaRefs.push({ fromSymbol, modelName: pascalModel })
      }
    }

    // vi.mock / jest.mock / vi.doMock / jest.doMock
    if (
      callee?.type === "MemberExpression" &&
      callee.object &&
      (callee.object as Record<string, unknown>).type === "Identifier" &&
      ((callee.object as Record<string, unknown>).name === "vi" ||
        (callee.object as Record<string, unknown>).name === "jest") &&
      callee.property &&
      (callee.property as Record<string, unknown>).type === "Identifier" &&
      ((callee.property as Record<string, unknown>).name === "mock" ||
        (callee.property as Record<string, unknown>).name === "doMock")
    ) {
      const first = args[0] as Record<string, unknown> | undefined
      if (first?.type === "Literal" && typeof first.value === "string") {
        const factory = args[1]
        const isPartial = factory
          ? containsIdentifier(factory, new Set(["importOriginal", "importActual"]))
          : false
        col.mocks.push({ specifier: first.value, isPartial })
      }
    }

    // E2E Playwright calls
    if (col.e2eTracker && callee) {
      let propName = ""
      if (
        callee.type === "MemberExpression" &&
        callee.property &&
        (callee.property as Record<string, unknown>).type === "Identifier"
      ) {
        propName = String((callee.property as Record<string, unknown>).name)
      } else if (callee.type === "Identifier") {
        propName = String(callee.name)
      }

      if (propName === "goto" && args[0]) {
        const arg0 = args[0] as Record<string, unknown>
        if (arg0.type === "Literal" && typeof arg0.value === "string") {
          col.e2eTracker.visitedRoutes.add(normalizeE2eRoutePattern(arg0.value))
        }
      } else if (propName === "route" && args[0]) {
        const arg0 = args[0] as Record<string, unknown>
        if (
          arg0.type === "Literal" &&
          typeof arg0.value === "string" &&
          arg0.value.includes("/api/")
        ) {
          const routePat = normalizeE2eRoutePattern(arg0.value)
          const handler = args[1]
          const isMocked = handler
            ? containsIdentifier(handler, new Set(["fulfill", "abort"]))
            : true
          if (isMocked) col.e2eTracker.mockedApiRoutes.add(routePat)
          else col.e2eTracker.liveApiRoutes.add(routePat)
        }
      } else if (propName === "describe" || propName === "test" || propName === "it") {
        const arg0 = args[0] as Record<string, unknown> | undefined
        if (arg0?.type === "Literal" && typeof arg0.value === "string") {
          for (const m of arg0.value.matchAll(/@([a-zA-Z0-9_-]+)/g)) {
            col.e2eTracker.tags.add(m[1]!.toLowerCase())
          }
          for (const word of arg0.value.toLowerCase().split(/[^a-z0-9]+/)) {
            if (word.length >= 3) col.e2eTracker.tags.add(word)
          }
        }
      }
    }
  }

  for (const [k, v] of Object.entries(obj)) {
    if (k === "start" || k === "end" || k === "loc" || k === "range") continue
    if (v && typeof v === "object") extractSpecialCalls(v, fromSymbol, col)
  }
}

function kebabToPascal(tag: string): string {
  return tag
    .split("-")
    .filter(Boolean)
    .map((p) => p.charAt(0).toUpperCase() + p.slice(1))
    .join("")
}

interface VueTemplateAnalysis {
  templateHash: string
  componentTags: string[]
  expressionIdentifiers: Set<string>
}

function analyzeVueTemplate(templateAst: unknown, filename: string): VueTemplateAnalysis {
  if (!templateAst) {
    return {
      templateHash: "",
      componentTags: [],
      expressionIdentifiers: new Set(),
    }
  }
  const templateHash = hashVueTemplateAst(templateAst)
  const componentTags = new Set<string>()
  const expressionIdentifiers = new Set<string>()

  const scanExprText = (exprText: string) => {
    const trimmed = exprText.trim()
    if (!trimmed) return
    try {
      const parsed = parseSync(`${filename}.expr.ts`, `(${trimmed})`, {
        rawTransfer: true,
      })
      const usage: IdUsage = { valueRefs: new Set(), typeRefs: new Set() }
      collectIdentifierUsages(parsed.program, usage, false)
      for (const id of usage.valueRefs) expressionIdentifiers.add(id)
    } catch {
      for (const m of trimmed.matchAll(/\b([A-Za-z_$][\w$]*)\b/g)) {
        expressionIdentifiers.add(m[1]!)
      }
    }
  }

  const walk = (node: unknown) => {
    if (!node || typeof node !== "object") return
    if (Array.isArray(node)) {
      for (const item of node) walk(item)
      return
    }
    const obj = node as Record<string, unknown>
    // NodeTypes.ELEMENT === 1, ElementTypes.COMPONENT === 1
    if (obj.type === 1 && typeof obj.tag === "string") {
      const tag = obj.tag
      if (obj.tagType === 1 || /^[A-Z]/.test(tag) || tag.includes("-")) {
        componentTags.add(tag)
        if (tag.includes("-")) componentTags.add(kebabToPascal(tag))
      }
      if (Array.isArray(obj.props)) {
        for (const prop of obj.props) {
          if (prop && typeof prop === "object") {
            const p = prop as Record<string, unknown>
            if (p.type === 7 && p.exp && typeof p.exp === "object") {
              const exp = p.exp as Record<string, unknown>
              if (typeof exp.content === "string") scanExprText(exp.content)
            }
          }
        }
      }
    } else if (obj.type === 5 && obj.content && typeof obj.content === "object") {
      // NodeTypes.INTERPOLATION === 5
      const content = obj.content as Record<string, unknown>
      if (typeof content.content === "string") scanExprText(content.content)
    }
    if (Array.isArray(obj.children)) walk(obj.children)
  }

  walk(templateAst)
  return {
    templateHash,
    componentTags: [...componentTags],
    expressionIdentifiers,
  }
}

function extractCssImportsAndVars(cssBlocks: string[]): {
  cssImports: string[]
  usesCssVars: boolean
} {
  const cssImports = new Set<string>()
  let usesCssVars = false
  for (const block of cssBlocks) {
    for (const m of block.matchAll(/@import\s+(?:url\()?["']([^"']+)["']\)?/g)) {
      cssImports.add(m[1]!)
    }
    if (/var\s*\(\s*--/.test(block)) {
      usesCssVars = true
    }
  }
  return { cssImports: [...cssImports], usesCssVars }
}

interface ParsedScriptResult {
  program: unknown
  parseError: boolean
  hasDynamicImport: boolean
  topLevelDecls: Map<
    string,
    { kind: string; nodes: unknown[]; isExported: boolean; isTypeOnly: boolean }
  >
  sideEffectNodes: unknown[]
  defaultExportNode: unknown | null
  defaultExportLocalName: string | null
  imports: Array<{
    specifier: string
    importedName: string
    localName: string
    isTypeOnly: boolean
    isSideEffectOnly: boolean
  }>
  reexports: ExtractedReexport[]
  declaredNames: Set<string>
  importedLocals: Set<string>
}

function parseTsJsProgram(filename: string, code: string): ParsedScriptResult {
  const res = parseSync(filename, code, { rawTransfer: true })
  const parseError = res.errors.some((e) => e.severity === "Error")

  // Check dynamic imports
  let hasDynamicImport = false
  for (const dyn of res.module.dynamicImports) {
    const slice = code.slice(dyn.moduleRequest.start, dyn.moduleRequest.end).trim()
    const isStaticLiteral =
      (slice.startsWith('"') && slice.endsWith('"') && !slice.slice(1, -1).includes('"')) ||
      (slice.startsWith("'") && slice.endsWith("'") && !slice.slice(1, -1).includes("'")) ||
      (slice.startsWith("`") && slice.endsWith("`") && !slice.includes("${"))
    if (!isStaticLiteral) {
      hasDynamicImport = true
    }
  }

  const topLevelDecls = new Map<
    string,
    { kind: string; nodes: unknown[]; isExported: boolean; isTypeOnly: boolean }
  >()
  const sideEffectNodes: unknown[] = []
  let defaultExportNode: unknown | null = null
  let defaultExportLocalName: string | null = null
  const declaredNames = new Set<string>()
  const exportedLocalNames = new Set<string>()

  const addDecl = (
    name: string,
    kind: string,
    node: unknown,
    isExported: boolean,
    isTypeOnly: boolean,
  ) => {
    declaredNames.add(name)
    if (isExported) exportedLocalNames.add(name)
    const existing = topLevelDecls.get(name)
    if (existing) {
      existing.nodes.push(node)
      existing.isExported = existing.isExported || isExported
      existing.isTypeOnly = existing.isTypeOnly && isTypeOnly
    } else {
      topLevelDecls.set(name, { kind, nodes: [node], isExported, isTypeOnly })
    }
  }

  const registerDeclaration = (decl: Record<string, unknown>, isExported: boolean) => {
    const t = String(decl.type)
    if (t === "FunctionDeclaration" || t === "TSDeclareFunction") {
      const id = decl.id as Record<string, unknown> | null
      if (id?.name)
        addDecl(String(id.name), "function", decl, isExported, t === "TSDeclareFunction")
    } else if (t === "ClassDeclaration") {
      const id = decl.id as Record<string, unknown> | null
      if (id?.name) addDecl(String(id.name), "class", decl, isExported, false)
    } else if (t === "VariableDeclaration" && Array.isArray(decl.declarations)) {
      for (const vd of decl.declarations) {
        const vdr = vd as Record<string, unknown>
        const names = new Set<string>()
        collectPatternNames(vdr.id, names)
        for (const name of names) addDecl(name, "variable", vdr, isExported, false)
      }
    } else if (t === "TSInterfaceDeclaration" || t === "TSTypeAliasDeclaration") {
      const id = decl.id as Record<string, unknown> | null
      if (id?.name) addDecl(String(id.name), "type", decl, isExported, true)
    } else if (t === "TSEnumDeclaration") {
      const id = decl.id as Record<string, unknown> | null
      if (id?.name) addDecl(String(id.name), "enum", decl, isExported, decl.const === true)
    }
  }

  // First pass: register exported local names from `export { a, b }`
  for (const exp of res.module.staticExports) {
    for (const entry of exp.entries) {
      if (!entry.moduleRequest && entry.localName.name) {
        exportedLocalNames.add(entry.localName.name)
      }
    }
  }

  for (const stmt of res.program.body) {
    const obj = stmt as unknown as Record<string, unknown>
    const t = String(obj.type)
    if (t === "ImportDeclaration") {
      continue
    } else if (t === "ExportNamedDeclaration") {
      if (obj.declaration) {
        registerDeclaration(obj.declaration as Record<string, unknown>, true)
      }
    } else if (t === "ExportDefaultDeclaration") {
      defaultExportNode = obj.declaration
      const decl = obj.declaration as Record<string, unknown> | undefined
      if (decl && (decl.type === "FunctionDeclaration" || decl.type === "ClassDeclaration")) {
        const id = decl.id as Record<string, unknown> | null
        if (id?.name) {
          defaultExportLocalName = String(id.name)
          registerDeclaration(decl, true)
        }
      } else if (decl && decl.type === "Identifier" && typeof decl.name === "string") {
        defaultExportLocalName = decl.name
      }
    } else if (t === "ExportAllDeclaration") {
      continue
    } else if (
      t === "FunctionDeclaration" ||
      t === "TSDeclareFunction" ||
      t === "ClassDeclaration" ||
      t === "VariableDeclaration" ||
      t === "TSInterfaceDeclaration" ||
      t === "TSTypeAliasDeclaration" ||
      t === "TSEnumDeclaration"
    ) {
      registerDeclaration(obj, false)
    } else {
      sideEffectNodes.push(obj)
    }
  }

  // Apply export flag for separate `export { foo }` statements
  for (const [name, info] of topLevelDecls) {
    if (exportedLocalNames.has(name)) info.isExported = true
  }

  const imports: ParsedScriptResult["imports"] = []
  const importedLocals = new Set<string>()
  for (const imp of res.module.staticImports) {
    const spec = imp.moduleRequest.value
    if (imp.entries.length === 0) {
      imports.push({
        specifier: spec,
        importedName: "__side_effect__",
        localName: "",
        isTypeOnly: false,
        isSideEffectOnly: true,
      })
    } else {
      for (const entry of imp.entries) {
        const importedName =
          entry.importName.kind === "Default"
            ? "default"
            : entry.importName.kind === "NamespaceObject"
              ? "*"
              : (entry.importName.name ?? "default")
        const localName = entry.localName.value
        importedLocals.add(localName)
        imports.push({
          specifier: spec,
          importedName,
          localName,
          isTypeOnly: entry.isType,
          isSideEffectOnly: false,
        })
      }
    }
  }

  // Static dynamic imports are tracked per-symbol via extractSpecialCalls (`col.staticDynImports`)
  // so `() => import('./Async.vue')` gets exact consumer attribution and resolves `"*"` (not `__module_init__`).

  const reexports: ExtractedReexport[] = []
  for (const exp of res.module.staticExports) {
    for (const entry of exp.entries) {
      if (!entry.moduleRequest) continue
      const spec = entry.moduleRequest.value
      const importName =
        entry.importName.kind === "AllButDefault"
          ? "*"
          : entry.importName.kind === "All"
            ? "*"
            : entry.importName.kind === "Name"
              ? (entry.importName.name ?? "*")
              : "default"
      const exportName =
        entry.exportName.kind === "None"
          ? "*"
          : entry.exportName.kind === "Default"
            ? "default"
            : (entry.exportName.name ?? "default")
      reexports.push({
        specifier: spec,
        importName,
        exportName,
        isTypeOnly: entry.isType,
      })
    }
  }

  return {
    program: res.program,
    parseError,
    hasDynamicImport,
    topLevelDecls,
    sideEffectNodes,
    defaultExportNode,
    defaultExportLocalName,
    imports,
    reexports,
    declaredNames,
    importedLocals,
  }
}

export function extractFileFacts(
  relPath: string,
  content: string,
  kind: FileKind,
  nuxtAutoImports?: Map<string, AutoImportEntry>,
  nitroAutoImports?: Map<string, AutoImportEntry>,
): ExtractedFileFacts {
  const baseFacts: ExtractedFileFacts = {
    relPath,
    parseStatus: "ok",
    hasDynamicImport: false,
    symbols: [],
    intraEdges: [],
    imports: [],
    reexports: [],
    autoImportRefs: [],
    provideInjectRefs: [],
    prismaModelRefs: [],
    apiCalls: [],
    mocks: [],
    cssImports: [],
    usesCssVars: false,
    hasStyleBlock: false,
    contentRefs: [],
  }

  if (kind === "config" || kind === "other") {
    baseFacts.parseStatus = "skipped"
    return baseFacts
  }

  if (kind === "prisma") {
    const p = extractPrismaFacts(content)
    baseFacts.symbols = p.symbols
    baseFacts.intraEdges = p.intraEdges
    return baseFacts
  }

  if (kind === "css") {
    const { cssImports, usesCssVars } = extractCssImportsAndVars([content])
    const styleHash = normalizeCssAndHash([content])
    baseFacts.cssImports = cssImports
    baseFacts.usesCssVars = usesCssVars
    baseFacts.hasStyleBlock = true
    baseFacts.symbols.push({
      name: "default",
      kind: "css",
      valueHash: "",
      typeHash: "",
      styleHash,
      isExported: true,
    })
    return baseFacts
  }

  if (kind === "vue") {
    const sfc = parseSfc(content, { filename: relPath })
    if (sfc.errors.length > 0) {
      baseFacts.parseStatus = "error"
      return baseFacts
    }
    const { descriptor } = sfc
    const scriptChunks: string[] = []
    if (descriptor.script?.content) scriptChunks.push(descriptor.script.content)
    if (descriptor.scriptSetup?.content) scriptChunks.push(descriptor.scriptSetup.content)
    const combinedScript = scriptChunks.join("\n")
    const isTs =
      descriptor.scriptSetup?.lang === "ts" ||
      descriptor.script?.lang === "ts" ||
      descriptor.scriptSetup?.attrs?.lang === "ts" ||
      descriptor.script?.attrs?.lang === "ts"
    const virtualName = `${relPath}.${isTs ? "ts" : "js"}`

    const parsed = parseTsJsProgram(virtualName, combinedScript)
    if (parsed.parseError) {
      baseFacts.parseStatus = "error"
      return baseFacts
    }
    baseFacts.contentRefs = collectContentRefs(parsed.program, kind)
    baseFacts.hasDynamicImport = parsed.hasDynamicImport

    const tpl = analyzeVueTemplate(descriptor.template?.ast, relPath)
    const cssBlocks = descriptor.styles.map((s) => s.content)
    const { cssImports, usesCssVars } = extractCssImportsAndVars(cssBlocks)
    baseFacts.cssImports = cssImports
    baseFacts.usesCssVars = usesCssVars
    baseFacts.hasStyleBlock = cssBlocks.length > 0

    // Collect usages across script + template
    const scriptUsage: IdUsage = { valueRefs: new Set(), typeRefs: new Set() }
    for (const info of parsed.topLevelDecls.values()) {
      for (const n of info.nodes) collectIdentifierUsages(n, scriptUsage, info.isTypeOnly)
    }
    for (const n of parsed.sideEffectNodes) collectIdentifierUsages(n, scriptUsage, false)
    if (parsed.defaultExportNode)
      collectIdentifierUsages(parsed.defaultExportNode, scriptUsage, false)
    for (const id of tpl.expressionIdentifiers) scriptUsage.valueRefs.add(id)
    for (const tag of tpl.componentTags) scriptUsage.valueRefs.add(tag)

    const col: SpecialCallCollectors = {
      mocks: baseFacts.mocks,
      apiCalls: baseFacts.apiCalls,
      provides: [],
      injects: [],
      prismaRefs: [],
      cjsRequires: [],
      staticDynImports: [],
    }
    extractSpecialCalls(
      [
        ...parsed.sideEffectNodes,
        ...[...parsed.topLevelDecls.values()].flatMap((d) => d.nodes),
        parsed.defaultExportNode,
      ],
      "default",
      col,
    )
    baseFacts.provideInjectRefs.push(...col.injects)
    baseFacts.prismaModelRefs.push(...col.prismaRefs)
    for (const p of col.provides) {
      baseFacts.symbols.push({
        name: `__provide__:${p.key}`,
        kind: "provide",
        valueHash: p.valueHash,
        typeHash: p.typeHash,
        styleHash: "",
        isExported: true,
      })
    }
    for (const req of col.cjsRequires) {
      baseFacts.imports.push({
        specifier: req.specifier,
        importedName: "*",
        localName: "",
        isTypeOnly: false,
        isSideEffectOnly: false,
        usedBySymbols: [req.fromSymbol],
        usedInTypesBySymbols: [],
      })
    }
    for (const sd of col.staticDynImports) {
      baseFacts.imports.push({
        specifier: sd.specifier,
        importedName: "*",
        localName: "",
        isTypeOnly: false,
        isSideEffectOnly: false,
        usedBySymbols: [sd.fromSymbol],
        usedInTypesBySymbols: [],
        edgeKindHint: sd.specifier.endsWith(".vue") ? "template_component" : undefined,
      })
    }

    // Compute SFC default symbol hashes (reusing parsed.program, zero double-parse)
    const scriptValueHash = hashAstValue(parsed.program)
    const scriptTypeHash = hashAstType(parsed.program)
    const valueHash = sha256Short(`${scriptValueHash}|${tpl.templateHash}`)
    const styleHash = normalizeCssAndHash(cssBlocks)

    baseFacts.symbols.push({
      name: "default",
      kind: "vue_component",
      valueHash,
      typeHash: scriptTypeHash,
      styleHash,
      isExported: true,
    })

    // Map imports (marking template component imports vs runtime vs type)
    const componentTagSet = new Set(tpl.componentTags)
    for (const imp of parsed.imports) {
      const isTemplateComp =
        !imp.isTypeOnly &&
        !imp.isSideEffectOnly &&
        (componentTagSet.has(imp.localName) || imp.specifier.endsWith(".vue"))
      const usedInValue =
        imp.isSideEffectOnly ||
        isTemplateComp ||
        (!imp.isTypeOnly && scriptUsage.valueRefs.has(imp.localName))
      const usedInType = imp.isTypeOnly || scriptUsage.typeRefs.has(imp.localName)

      baseFacts.imports.push({
        specifier: imp.specifier,
        importedName: imp.importedName,
        localName: imp.localName,
        isTypeOnly: imp.isTypeOnly || (!usedInValue && usedInType),
        isSideEffectOnly: imp.isSideEffectOnly,
        usedBySymbols: usedInValue ? ["default"] : [],
        usedInTypesBySymbols: usedInType ? ["default"] : [],
        edgeKindHint: isTemplateComp ? "template_component" : undefined,
      })
    }

    // Nuxt auto-imports in Vue <template> and <script setup>
    if (nuxtAutoImports) {
      const seenAuto = new Set<string>()
      for (const tag of tpl.componentTags) {
        if (parsed.importedLocals.has(tag)) continue
        const entry = nuxtAutoImports.get(tag)
        if (
          entry &&
          entry.filePath !== relPath &&
          !seenAuto.has(`${entry.filePath}#${entry.exportName}`)
        ) {
          seenAuto.add(`${entry.filePath}#${entry.exportName}`)
          baseFacts.autoImportRefs.push({
            fromSymbol: "default",
            entry,
            edgeKind: "nuxt_auto_import",
          })
        }
      }
      for (const id of scriptUsage.valueRefs) {
        if (parsed.importedLocals.has(id) || parsed.declaredNames.has(id)) continue
        const entry = nuxtAutoImports.get(id)
        if (
          entry &&
          entry.filePath !== relPath &&
          !seenAuto.has(`${entry.filePath}#${entry.exportName}`)
        ) {
          seenAuto.add(`${entry.filePath}#${entry.exportName}`)
          baseFacts.autoImportRefs.push({
            fromSymbol: "default",
            entry,
            edgeKind: "nuxt_auto_import",
          })
        }
      }
    }

    return baseFacts
  }

  // Standard TS / JS / Test file
  const parsed = parseTsJsProgram(relPath, content)
  if (parsed.parseError) {
    baseFacts.parseStatus = "error"
    return baseFacts
  }
  baseFacts.contentRefs = collectContentRefs(parsed.program, kind)
  baseFacts.hasDynamicImport = parsed.hasDynamicImport
  baseFacts.reexports = parsed.reexports

  const e2eTracker =
    kind === "test_e2e"
      ? {
          visitedRoutes: new Set<string>(),
          mockedApiRoutes: new Set<string>(),
          liveApiRoutes: new Set<string>(),
          tags: new Set<string>(),
        }
      : undefined

  // Build symbols and per-symbol identifier usages
  const symbolUsage = new Map<string, IdUsage>()

  const col: SpecialCallCollectors = {
    mocks: baseFacts.mocks,
    apiCalls: baseFacts.apiCalls,
    provides: [],
    injects: [],
    prismaRefs: [],
    cjsRequires: [],
    staticDynImports: [],
    e2eTracker,
  }

  for (const [name, decl] of parsed.topLevelDecls) {
    const valueHash = decl.isTypeOnly ? "" : hashAstValue(decl.nodes)
    const typeHash = hashAstType(decl.nodes)
    baseFacts.symbols.push({
      name,
      kind: decl.kind,
      valueHash,
      typeHash,
      styleHash: "",
      isExported: decl.isExported,
    })

    const usage: IdUsage = { valueRefs: new Set(), typeRefs: new Set() }
    for (const n of decl.nodes) collectIdentifierUsages(n, usage, decl.isTypeOnly)
    usage.valueRefs.delete(name)
    usage.typeRefs.delete(name)
    symbolUsage.set(name, usage)

    extractSpecialCalls(decl.nodes, name, col)
  }

  // Default export (if not already covered by named function/class declaration)
  if (parsed.defaultExportNode) {
    if (parsed.defaultExportLocalName && parsed.topLevelDecls.has(parsed.defaultExportLocalName)) {
      baseFacts.intraEdges.push({
        fromSymbol: "default",
        toSymbol: parsed.defaultExportLocalName,
      })
      const refDecl = parsed.topLevelDecls.get(parsed.defaultExportLocalName)!
      baseFacts.symbols.push({
        name: "default",
        kind: "default_export",
        valueHash: hashAstValue(refDecl.nodes),
        typeHash: hashAstType(refDecl.nodes),
        styleHash: "",
        isExported: true,
      })
    } else {
      baseFacts.symbols.push({
        name: "default",
        kind: "default_export",
        valueHash: hashAstValue(parsed.defaultExportNode),
        typeHash: hashAstType(parsed.defaultExportNode),
        styleHash: "",
        isExported: true,
      })
      const usage: IdUsage = { valueRefs: new Set(), typeRefs: new Set() }
      collectIdentifierUsages(parsed.defaultExportNode, usage, false)
      symbolUsage.set("default", usage)
      extractSpecialCalls(parsed.defaultExportNode, "default", col)
    }
  }

  // Synthetic __module_init__ for top-level side effects & test describe/it blocks
  const initValueHash =
    parsed.sideEffectNodes.length > 0 ? hashAstValue(parsed.sideEffectNodes) : ""
  const initTypeHash = parsed.sideEffectNodes.length > 0 ? hashAstType(parsed.sideEffectNodes) : ""
  baseFacts.symbols.push({
    name: "__module_init__",
    kind: "module_init",
    valueHash: initValueHash,
    typeHash: initTypeHash,
    styleHash: "",
    isExported: true,
  })
  const initUsage: IdUsage = { valueRefs: new Set(), typeRefs: new Set() }
  collectIdentifierUsages(parsed.sideEffectNodes, initUsage, false)
  symbolUsage.set("__module_init__", initUsage)
  extractSpecialCalls(parsed.sideEffectNodes, "__module_init__", col)

  baseFacts.provideInjectRefs.push(...col.injects)
  baseFacts.prismaModelRefs.push(...col.prismaRefs)
  for (const p of col.provides) {
    baseFacts.symbols.push({
      name: `__provide__:${p.key}`,
      kind: "provide",
      valueHash: p.valueHash,
      typeHash: p.typeHash,
      styleHash: "",
      isExported: true,
    })
  }
  for (const req of col.cjsRequires) {
    baseFacts.imports.push({
      specifier: req.specifier,
      importedName: "*",
      localName: "",
      isTypeOnly: false,
      isSideEffectOnly: false,
      usedBySymbols: [req.fromSymbol],
      usedInTypesBySymbols: [],
    })
  }
  for (const sd of col.staticDynImports) {
    baseFacts.imports.push({
      specifier: sd.specifier,
      importedName: "*",
      localName: "",
      isTypeOnly: false,
      isSideEffectOnly: false,
      usedBySymbols: [sd.fromSymbol],
      usedInTypesBySymbols: [],
      edgeKindHint: sd.specifier.endsWith(".vue") ? "template_component" : undefined,
    })
  }

  // Build intra-file dependencies (fromSymbol -> toTopLevelSymbol)
  for (const [fromSym, usage] of symbolUsage) {
    for (const ref of usage.valueRefs) {
      if (parsed.declaredNames.has(ref) && ref !== fromSym) {
        baseFacts.intraEdges.push({ fromSymbol: fromSym, toSymbol: ref })
      }
    }
  }

  // Map imports to exact local consumer symbols
  const localToImports = new Map<string, typeof parsed.imports>()
  for (const imp of parsed.imports) {
    if (imp.isSideEffectOnly) {
      baseFacts.imports.push({
        specifier: imp.specifier,
        importedName: imp.importedName,
        localName: "",
        isTypeOnly: false,
        isSideEffectOnly: true,
        usedBySymbols: ["__module_init__"],
        usedInTypesBySymbols: [],
      })
      continue
    }
    if (!localToImports.has(imp.localName)) localToImports.set(imp.localName, [])
    localToImports.get(imp.localName)!.push(imp)
  }

  for (const [localName, impList] of localToImports) {
    const usedBy = new Set<string>()
    const usedInTypesBy = new Set<string>()
    for (const [symName, usage] of symbolUsage) {
      if (usage.valueRefs.has(localName)) usedBy.add(symName)
      if (usage.typeRefs.has(localName)) usedInTypesBy.add(symName)
    }
    for (const imp of impList) {
      const effectiveTypeOnly = imp.isTypeOnly || (usedBy.size === 0 && usedInTypesBy.size > 0)
      baseFacts.imports.push({
        specifier: imp.specifier,
        importedName: imp.importedName,
        localName: imp.localName,
        isTypeOnly: effectiveTypeOnly,
        isSideEffectOnly: false,
        usedBySymbols: imp.isTypeOnly ? [] : [...usedBy],
        usedInTypesBySymbols: [...usedInTypesBy],
      })
    }
  }

  // Nuxt auto-imports in composables/stores/utils AND Nitro server/utils/* auto-imports
  const isServerFile = relPath.includes("/server/") || relPath.startsWith("server/")
  const activeAutoImports = isServerFile && nitroAutoImports ? nitroAutoImports : nuxtAutoImports
  if (activeAutoImports) {
    const seenAuto = new Set<string>()
    for (const [symName, usage] of symbolUsage) {
      for (const id of usage.valueRefs) {
        if (parsed.importedLocals.has(id) || parsed.declaredNames.has(id)) continue
        const entry =
          activeAutoImports.get(id) ?? (isServerFile ? nuxtAutoImports?.get(id) : undefined)
        if (entry && entry.filePath !== relPath) {
          const key = `${symName}|${entry.filePath}#${entry.exportName}`
          if (!seenAuto.has(key)) {
            seenAuto.add(key)
            baseFacts.autoImportRefs.push({
              fromSymbol: symName,
              entry,
              edgeKind: "nuxt_auto_import",
            })
          }
        }
      }
    }
  }

  if (e2eTracker) {
    for (const word of path.posix
      .basename(relPath, path.posix.extname(relPath))
      .toLowerCase()
      .split(/[^a-z0-9]+/)) {
      if (word.length >= 3 && word !== "spec" && word !== "test") e2eTracker.tags.add(word)
    }
    baseFacts.e2eMeta = {
      visitedRoutes: [...e2eTracker.visitedRoutes],
      mockedApiRoutes: [...e2eTracker.mockedApiRoutes],
      liveApiRoutes: [...e2eTracker.liveApiRoutes],
      tags: [...e2eTracker.tags],
    }
  }

  return baseFacts
}
