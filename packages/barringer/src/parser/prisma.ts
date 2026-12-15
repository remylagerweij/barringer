import { sha256Short } from "./ast-hash.js"
import type { ExtractedSymbol } from "./extract.js"

export interface PrismaParseResult {
  symbols: ExtractedSymbol[]
  intraEdges: Array<{ fromSymbol: string; toSymbol: string }>
}

function stripPrismaComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/\/\/[^\n]*/g, "")
}

function normalizeBlock(blockBody: string): string {
  return blockBody.replace(/\s+/g, " ").trim()
}

export function extractPrismaFacts(content: string): PrismaParseResult {
  const clean = stripPrismaComments(content)
  const symbols: ExtractedSymbol[] = []
  const intraEdges: Array<{ fromSymbol: string; toSymbol: string }> = []

  const configBlocks: string[] = []
  const enumNames = new Set<string>()
  const modelBodies: Array<{ name: string; body: string }> = []

  const blockRegex = /\b(model|enum|type|view|datasource|generator)\s+([A-Za-z_][A-Za-z0-9_]*)\s*\{([^}]*)\}/g
  for (const m of clean.matchAll(blockRegex)) {
    const kw = m[1]
    const name = m[2]
    const body = normalizeBlock(m[3])

    if (kw === "datasource" || kw === "generator") {
      configBlocks.push(`${kw}:${name}:${body}`)
    } else if (kw === "enum") {
      enumNames.add(name)
      const h = sha256Short(`${kw}:${name}:${body}`)
      symbols.push({
        name,
        kind: "prisma_enum",
        valueHash: h,
        typeHash: h,
        styleHash: "",
        isExported: true,
      })
    } else {
      modelBodies.push({ name, body })
      const h = sha256Short(`${kw}:${name}:${body}`)
      symbols.push({
        name,
        kind: "prisma_model",
        valueHash: h,
        typeHash: h,
        styleHash: "",
        isExported: true,
      })
    }
  }

  for (const mb of modelBodies) {
    for (const enumName of enumNames) {
      if (new RegExp(`\\b${enumName}\\b`).test(mb.body)) {
        intraEdges.push({ fromSymbol: mb.name, toSymbol: enumName })
      }
    }
  }

  const cfgHash = configBlocks.length > 0 ? sha256Short(configBlocks.sort().join("|")) : ""
  symbols.push({
    name: "__prisma_config__",
    kind: "prisma_config",
    valueHash: cfgHash,
    typeHash: cfgHash,
    styleHash: "",
    isExported: true,
  })

  return { symbols, intraEdges }
}

