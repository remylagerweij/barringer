import { createHash } from "node:crypto"
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { Worker } from "node:worker_threads"
import type { AutoImportEntry } from "../types.js"
import { extractFileFacts } from "./extract.js"
import type { ParseWorkItem, ParseWorkOutput } from "./parse-worker.js"

const PARALLEL_THRESHOLD = 250

function resolveWorkerScript(): string | null {
  const here = path.dirname(fileURLToPath(import.meta.url))
  const directJs = path.join(here, "parse-worker.js")
  if (existsSync(directJs)) return directJs
  // From src/ via tsx the worker is the compiled dist copy; a dist older than src parses with stale code.
  const distJs = path.resolve(here, "../../dist/parser/parse-worker.js")
  if (existsSync(distJs) && statSync(distJs).mtimeMs >= newestMtime(path.resolve(here, "..")))
    return distJs
  return null
}

function newestMtime(dir: string): number {
  let newest = 0
  for (const entry of readdirSync(dir, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile() || !entry.name.endsWith(".ts")) continue
    newest = Math.max(newest, statSync(path.join(entry.parentPath, entry.name)).mtimeMs)
  }
  return newest
}

export function parseFilesSync(
  items: ParseWorkItem[],
  nuxtAutoImports: Map<string, Map<string, AutoImportEntry>>,
  nitroAutoImports: Map<string, Map<string, AutoImportEntry>>,
): ParseWorkOutput[] {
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
      nuxtAutoImports.get(item.workspace),
      nitroAutoImports.get(item.workspace),
    )
    results.push({ relPath: item.relPath, contentHash, facts })
  }
  return results
}

export async function parseFilesParallel(
  items: ParseWorkItem[],
  nuxtAutoImports: Map<string, Map<string, AutoImportEntry>>,
  nitroAutoImports: Map<string, Map<string, AutoImportEntry>>,
): Promise<ParseWorkOutput[]> {
  const workerScript = items.length >= PARALLEL_THRESHOLD ? resolveWorkerScript() : null
  if (!workerScript) {
    return parseFilesSync(items, nuxtAutoImports, nitroAutoImports)
  }

  const cpuCount =
    typeof os.availableParallelism === "function" ? os.availableParallelism() : os.cpus().length
  const workerCount = Math.min(Math.max(2, cpuCount - 1), 6, Math.ceil(items.length / 120))
  if (workerCount <= 1) {
    return parseFilesSync(items, nuxtAutoImports, nitroAutoImports)
  }

  const serializedNuxt = [...nuxtAutoImports.entries()].map(([ws, m]) => [ws, [...m.entries()]])
  const serializedNitro = [...nitroAutoImports.entries()].map(([ws, m]) => [ws, [...m.entries()]])

  const chunkSize = Math.ceil(items.length / workerCount)
  const chunks: ParseWorkItem[][] = []
  for (let i = 0; i < items.length; i += chunkSize) {
    chunks.push(items.slice(i, i + chunkSize))
  }

  const tasks = chunks.map(
    (chunk) =>
      new Promise<ParseWorkOutput[]>((resolve, reject) => {
        const w = new Worker(workerScript, {
          workerData: {
            nuxtAutoImports: serializedNuxt,
            nitroAutoImports: serializedNitro,
          },
        })
        w.once("message", (out: ParseWorkOutput[]) => {
          w.terminate().catch(() => {})
          resolve(out)
        })
        w.once("error", (err) => {
          w.terminate().catch(() => {})
          reject(err)
        })
        w.postMessage(chunk)
      }),
  )

  const batches = await Promise.all(tasks)
  return batches.flat()
}
