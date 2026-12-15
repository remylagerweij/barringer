import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { performance } from "node:perf_hooks"
import { DatabaseSync } from "node:sqlite"
import { parseSync } from "oxc-parser"
import { ResolverFactory } from "oxc-resolver"
import { parse as parseSfc } from "@vue/compiler-sfc"
import ts from "typescript"

function generateSampleTs(index: number): string {
  return `
import { computed, ref } from 'vue'
import { formatCurrency, clampValue } from '@lab/domain'
import type { VehicleSummary, PricingRule } from '@lab/contracts'

export interface ComputedQuote_${index} {
  subtotal: number
  tax: number
  total: number
  currency: string
}

const INTERNAL_RATE_${index} = 0.21

function helperRound_${index}(val: number): number {
  return Math.round(val * 100) / 100
}

export function calculateQuote_${index}(
  basePrice: number,
  discount: number,
  rule?: PricingRule,
): ComputedQuote_${index} {
  const adjusted = clampValue(basePrice - discount, 0, 1_000_000)
  const tax = helperRound_${index}(adjusted * (rule?.taxRate ?? INTERNAL_RATE_${index}))
  const total = helperRound_${index}(adjusted + tax)
  return {
    subtotal: adjusted,
    tax,
    total,
    currency: formatCurrency(total),
  }
}

export const useQuoteState_${index} = (initial: number) => {
  const price = ref(initial)
  const formatted = computed(() => formatCurrency(price.value))
  return { price, formatted }
}
`
}

function generateSampleVue(index: number): string {
  return `<script setup lang="ts">
import { computed } from 'vue'
import { calculateQuote_${index} } from './quote-${index}'

const props = defineProps<{ basePrice: number; discount: number }>()
const quote = computed(() => calculateQuote_${index}(props.basePrice, props.discount))
</script>

<template>
  <div class="quote-card">
    <UiPriceTag :amount="quote.total" />
    <span class="tax">{{ quote.tax }}</span>
  </div>
</template>

<style scoped>
.quote-card {
  display: flex;
  gap: 8px;
}
</style>
`
}

function benchParsing() {
  const N = 1000
  const tsSources = Array.from({ length: N }, (_, i) => ({
    name: `quote-${i}.ts`,
    code: generateSampleTs(i),
  }))
  const vueSources = Array.from({ length: N }, (_, i) => ({
    name: `QuoteCard${i}.vue`,
    code: generateSampleVue(i),
  }))
  const totalBytes = tsSources.reduce((acc, s) => acc + Buffer.byteLength(s.code), 0)

  // Warmup
  for (let i = 0; i < 20; i++) {
    parseSync(tsSources[i].name, tsSources[i].code)
    parseSync(tsSources[i].name, tsSources[i].code, { rawTransfer: true })
    ts.createSourceFile(tsSources[i].name, tsSources[i].code, ts.ScriptTarget.ESNext, true)
    parseSfc(vueSources[i].code, { filename: vueSources[i].name })
  }

  // oxc-parser (JSON transfer)
  const t0 = performance.now()
  let oxcAstNodes = 0
  for (const s of tsSources) {
    const res = parseSync(s.name, s.code)
    oxcAstNodes += res.program.body.length
  }
  const oxcMs = performance.now() - t0

  // oxc-parser (rawTransfer)
  const t0r = performance.now()
  let oxcRawNodes = 0
  for (const s of tsSources) {
    const res = parseSync(s.name, s.code, { rawTransfer: true })
    oxcRawNodes += res.program.body.length
  }
  const oxcRawMs = performance.now() - t0r

  // TypeScript createSourceFile
  const t1 = performance.now()
  let tsNodes = 0
  for (const s of tsSources) {
    const sf = ts.createSourceFile(s.name, s.code, ts.ScriptTarget.ESNext, true)
    tsNodes += sf.statements.length
  }
  const tsMs = performance.now() - t1

  // @vue/compiler-sfc + oxc-parser on Vue SFCs
  const t2 = performance.now()
  let vueScripts = 0
  for (const v of vueSources) {
    const { descriptor } = parseSfc(v.code, { filename: v.name })
    const script = descriptor.scriptSetup?.content ?? descriptor.script?.content ?? ""
    const res = parseSync(`${v.name}.ts`, script)
    vueScripts += res.program.body.length
  }
  const vueMs = performance.now() - t2

  return {
    N,
    totalKB: +(totalBytes / 1024).toFixed(1),
    oxcMs: +oxcMs.toFixed(2),
    oxcFilesPerSec: Math.round((N / oxcMs) * 1000),
    oxcMbPerSec: +((totalBytes / (1024 * 1024)) / (oxcMs / 1000)).toFixed(2),
    oxcRawMs: +oxcRawMs.toFixed(2),
    oxcRawFilesPerSec: Math.round((N / oxcRawMs) * 1000),
    oxcRawMbPerSec: +((totalBytes / (1024 * 1024)) / (oxcRawMs / 1000)).toFixed(2),
    tsMs: +tsMs.toFixed(2),
    tsFilesPerSec: Math.round((N / tsMs) * 1000),
    speedupVsTs: +(tsMs / oxcRawMs).toFixed(2),
    vueMs: +vueMs.toFixed(2),
    vueFilesPerSec: Math.round((N / vueMs) * 1000),
    sanity: { oxcAstNodes, oxcRawNodes, tsNodes, vueScripts },
  }
}

function benchResolver(tmpDir: string) {
  const pkgA = path.join(tmpDir, "packages/domain/src")
  const appDir = path.join(tmpDir, "apps/web/src")
  mkdirSync(pkgA, { recursive: true })
  mkdirSync(appDir, { recursive: true })

  writeFileSync(
    path.join(tmpDir, "packages/domain/package.json"),
    JSON.stringify({ name: "@lab/domain", exports: { ".": "./src/index.ts" } }),
  )
  writeFileSync(path.join(pkgA, "index.ts"), "export const x = 1;\n")
  writeFileSync(path.join(pkgA, "pricing.ts"), "export const price = 2;\n")
  writeFileSync(
    path.join(tmpDir, "apps/web/tsconfig.json"),
    JSON.stringify({
      compilerOptions: {
        baseUrl: ".",
        paths: { "@/*": ["./src/*"] },
      },
    }),
  )
  writeFileSync(path.join(appDir, "Button.vue"), "<template><button/></template>\n")
  writeFileSync(path.join(appDir, "entry.ts"), "import '@lab/domain';\n")
  mkdirSync(path.join(tmpDir, "apps/web/node_modules/@lab"), { recursive: true })
  // Create relative module targets and resolve via tsconfig + relative paths
  const resolver = new ResolverFactory({
    tsconfig: { configFile: path.join(tmpDir, "apps/web/tsconfig.json"), references: "auto" },
    extensions: [".ts", ".tsx", ".vue", ".js", ".mjs", ".json"],
    conditionNames: ["types", "import", "default"],
    mainFields: ["module", "main"],
    symlinks: true,
  })

  const entryFile = path.join(appDir, "entry.ts")
  const N = 5000
  // Warmup
  resolver.resolveFileSync(entryFile, "@/Button.vue")
  resolver.resolveFileSync(entryFile, "../../../packages/domain/src/pricing")

  const t0 = performance.now()
  let resolved = 0
  for (let i = 0; i < N; i++) {
    const r1 = resolver.resolveFileSync(entryFile, "@/Button.vue")
    const r2 = resolver.resolveFileSync(entryFile, "../../../packages/domain/src/pricing")
    if (r1.path && r2.path) resolved += 2
  }
  const elapsedMs = performance.now() - t0
  return {
    lookups: N * 2,
    resolved,
    elapsedMs: +elapsedMs.toFixed(2),
    lookupsPerSec: Math.round(((N * 2) / elapsedMs) * 1000),
    usPerLookup: +((elapsedMs * 1000) / (N * 2)).toFixed(2),
  }
}

function benchStorageAndCsr(tmpDir: string) {
  const dbPath = path.join(tmpDir, "graph.db")
  const csrPath = path.join(tmpDir, "graph.csr.bin")
  const db = new DatabaseSync(dbPath)
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = NORMAL;
    CREATE TABLE files (id INTEGER PRIMARY KEY, path TEXT UNIQUE, hash TEXT);
    CREATE TABLE symbols (id INTEGER PRIMARY KEY, file_id INTEGER, name TEXT, hash TEXT);
    CREATE TABLE edges (src INTEGER, dst INTEGER, kind INTEGER);
    CREATE INDEX idx_edges_dst ON edges(dst);
    CREATE INDEX idx_symbols_file ON symbols(file_id);
  `)

  const NODES = 5000
  const EDGES_PER_NODE = 6
  const TOTAL_EDGES = NODES * EDGES_PER_NODE

  const insertFile = db.prepare("INSERT INTO files(path, hash) VALUES (?, ?)")
  const insertSymbol = db.prepare("INSERT INTO symbols(file_id, name, hash) VALUES (?, ?, ?)")
  const insertEdge = db.prepare("INSERT INTO edges(src, dst, kind) VALUES (?, ?, ?)")

  const tSeed = performance.now()
  db.exec("BEGIN")
  for (let i = 1; i <= NODES; i++) {
    insertFile.run(`src/mod-${i}.ts`, `h-${i}`)
    insertSymbol.run(i, `sym_${i}`, `sh-${i}`)
  }
  for (let i = 1; i <= NODES; i++) {
    for (let k = 1; k <= EDGES_PER_NODE; k++) {
      const dst = ((i + k * 7) % NODES) + 1
      insertEdge.run(i, dst, 1)
    }
  }
  db.exec("COMMIT")
  const seedMs = performance.now() - tSeed

  // Measure incremental upsert for 1, 10, 50 files
  const updFile = db.prepare("UPDATE files SET hash = ? WHERE id = ?")
  const delEdges = db.prepare("DELETE FROM edges WHERE src = ?")
  const benchUpsert = (count: number) => {
    const t0 = performance.now()
    db.exec("BEGIN")
    for (let i = 1; i <= count; i++) {
      updFile.run(`h-new-${i}`, i)
      delEdges.run(i)
      for (let k = 1; k <= EDGES_PER_NODE; k++) {
        insertEdge.run(i, ((i + k * 11) % NODES) + 1, 1)
      }
    }
    db.exec("COMMIT")
    return +(performance.now() - t0).toFixed(3)
  }

  const upsert1Ms = benchUpsert(1)
  const upsert10Ms = benchUpsert(10)
  const upsert50Ms = benchUpsert(50)

  // Build CSR binary (reverse adjacency: dst -> [src...])
  const tBuildCsr = performance.now()
  const rows = db.prepare("SELECT src, dst, kind FROM edges").all() as Array<{
    src: number
    dst: number
    kind: number
  }>
  const counts = new Uint32Array(NODES + 1)
  for (const r of rows) counts[r.dst]++
  const offsets = new Uint32Array(NODES + 2)
  for (let i = 1; i <= NODES; i++) offsets[i + 1] = offsets[i] + counts[i]
  const targets = new Uint32Array(rows.length)
  const kinds = new Uint8Array(rows.length)
  const cursor = new Uint32Array(offsets)
  for (const r of rows) {
    const pos = cursor[r.dst]++
    targets[pos] = r.src
    kinds[pos] = r.kind
  }
  // Write binary CSR: [4B nodes][4B edges][offsets][targets][kinds]
  const header = Buffer.alloc(8)
  header.writeUInt32LE(NODES, 0)
  header.writeUInt32LE(rows.length, 4)
  const buf = Buffer.concat([
    header,
    Buffer.from(offsets.buffer, offsets.byteOffset, offsets.byteLength),
    Buffer.from(targets.buffer, targets.byteOffset, targets.byteLength),
    Buffer.from(kinds.buffer, kinds.byteOffset, kinds.byteLength),
  ])
  writeFileSync(csrPath, buf)
  const csrBuildMs = performance.now() - tBuildCsr

  // Load CSR from disk & run reverse BFS
  const tLoad = performance.now()
  const raw = readFileSync(csrPath)
  const n = raw.readUInt32LE(0)
  const e = raw.readUInt32LE(4)
  const offByteLen = (n + 2) * 4
  const tgtByteLen = e * 4
  const loadedOffsets = new Uint32Array(raw.buffer, raw.byteOffset + 8, n + 2)
  const loadedTargets = new Uint32Array(raw.buffer, raw.byteOffset + 8 + offByteLen, e)
  const loadMs = performance.now() - tLoad

  const tBfs = performance.now()
  let visitedTotal = 0
  for (let iter = 0; iter < 100; iter++) {
    const visited = new Uint8Array(n + 1)
    const queue = new Uint32Array(n + 1)
    let head = 0
    let tail = 0
    const seed = (iter % 100) + 1
    visited[seed] = 1
    queue[tail++] = seed
    while (head < tail) {
      const curr = queue[head++]
      const start = loadedOffsets[curr]
      const end = loadedOffsets[curr + 1]
      for (let idx = start; idx < end; idx++) {
        const nxt = loadedTargets[idx]
        if (!visited[nxt]) {
          visited[nxt] = 1
          queue[tail++] = nxt
        }
      }
    }
    visitedTotal += tail
  }
  const bfs100Ms = performance.now() - tBfs

  // SQLite recursive CTE comparison (10 runs)
  const bfsStmt = db.prepare(`
    WITH RECURSIVE reach(id) AS (
      SELECT ?
      UNION
      SELECT e.src FROM edges e JOIN reach r ON e.dst = r.id
    )
    SELECT id FROM reach
  `)
  const tSqlBfs = performance.now()
  let sqlTotal = 0
  for (let iter = 0; iter < 10; iter++) {
    const res = bfsStmt.all((iter % 100) + 1)
    sqlTotal += res.length
  }
  const sqlBfs10Ms = performance.now() - tSqlBfs

  db.close()

  return {
    nodes: NODES,
    edges: TOTAL_EDGES,
    sqliteSeedMs: +seedMs.toFixed(2),
    upsert1Ms,
    upsert10Ms,
    upsert50Ms,
    csrBuildMs: +csrBuildMs.toFixed(2),
    csrSizeKB: +(buf.byteLength / 1024).toFixed(1),
    csrLoadMs: +loadMs.toFixed(3),
    csrBfsAvgMs: +(bfs100Ms / 100).toFixed(4),
    sqliteCteBfsAvgMs: +(sqlBfs10Ms / 10).toFixed(3),
    sanity: { visitedTotal, sqlTotal },
  }
}

const tmpDir = mkdtempSync(path.join(tmpdir(), "br-p1-"))
try {
  const parsing = benchParsing()
  const resolver = benchResolver(tmpDir)
  const storage = benchStorageAndCsr(tmpDir)
  console.log(JSON.stringify({ parsing, resolver, storage }, null, 2))
} finally {
  rmSync(tmpDir, { recursive: true, force: true })
}
