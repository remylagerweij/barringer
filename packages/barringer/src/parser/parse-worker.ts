import { createHash } from "node:crypto"
import { readFileSync } from "node:fs"
import { parentPort, workerData } from "node:worker_threads"
import type { AutoImportEntry, FileKind } from "../types.js"
import { extractFileFacts, type ExtractedFileFacts } from "./extract.js"

export interface ParseWorkItem {
  relPath: string
  absPath: string
  kind: FileKind
  workspace: string
}

export interface ParseWorkOutput {
  relPath: string
  contentHash: string
  facts: ExtractedFileFacts
}

interface WorkerInitData {
  nuxtAutoImports: Array<[string, Array<[string, AutoImportEntry]>]>
  nitroAutoImports: Array<[string, Array<[string, AutoImportEntry]>]>
}

const init = workerData as WorkerInitData
const nuxtMap = new Map<string, Map<string, AutoImportEntry>>(
  init.nuxtAutoImports.map(([ws, entries]) => [ws, new Map(entries)]),
)
const nitroMap = new Map<string, Map<string, AutoImportEntry>>(
  init.nitroAutoImports.map(([ws, entries]) => [ws, new Map(entries)]),
)

parentPort?.on("message", (items: ParseWorkItem[]) => {
  const results: ParseWorkOutput[] = []
  for (const item of items) {
    let content = ""
    try {
      content = readFileSync(item.absPath, "utf8")
    } catch {
      continue
    }
    const contentHash = createHash("sha256").update(content).digest("hex")
    const facts = extractFileFacts(
      item.relPath,
      content,
      item.kind,
      nuxtMap.get(item.workspace),
      nitroMap.get(item.workspace),
    )
    results.push({ relPath: item.relPath, contentHash, facts })
  }
  parentPort?.postMessage(results)
})

