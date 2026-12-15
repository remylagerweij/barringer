#!/usr/bin/env node
import path from "node:path"
import {
  analyzeBlastRadius,
  buildGraph,
  explainTarget,
  exportCoFailureHistory,
  importCoFailureHistory,
  ingestCoverage,
  recordCiResults,
  syncGraph,
  trainE2eModel,
} from "./index.js"

function parseArgs(argv: string[]): {
  command: string
  positional: string[]
  flags: Record<string, string | boolean>
} {
  const args = argv.slice(2)
  const command = args[0] && !args[0].startsWith("-") ? args[0] : "--help"
  const positional: string[] = []
  const flags: Record<string, string | boolean> = {}

  for (let i = command === "--help" ? 0 : 1; i < args.length; i++) {
    const a = args[i]!
    if (a.startsWith("--")) {
      const eq = a.indexOf("=")
      if (eq !== -1) {
        flags[a.slice(2, eq)] = a.slice(eq + 1)
      } else {
        const key = a.slice(2)
        const next = args[i + 1]
        if (next && !next.startsWith("-")) {
          flags[key] = next
          i++
        } else {
          flags[key] = true
        }
      }
    } else if (a === "-h") {
      flags.help = true
    } else {
      positional.push(a)
    }
  }
  return { command, positional, flags }
}

function printHelp() {
  console.log(`barringer - Sub-second symbol-level & hybrid GBDT blast-radius analyzer

Usage:
  barringer build           [--root <dir>] [--db <dir>] [--config <file>] [--json]
  barringer sync            [--root <dir>] [--db <dir>] [--config <file>] [--git-hint] [--json]
  barringer analyze         [--root <dir>] [--db <dir>] [--config <file>] [--base <ref>] [--head <ref>] [--staged] [--e2e-threshold <n>] [--json]
  barringer explain         <target> [--root <dir>] [--db <dir>] [--config <file>] [--base <ref>] [--head <ref>] [--json]
  barringer train           [--root <dir>] [--db <dir>] [--history <file>] [--json]
  barringer ingest-coverage <file> [--root <dir>] [--db <dir>] [--json]
  barringer record-ci       --results <file> [--root <dir>] [--db <dir>] [--base <ref>] [--head <ref>] [--append-jsonl <file>] [--json]
  barringer export-history  --out <file> [--root <dir>] [--db <dir>] [--json]
  barringer import-history  --in <file> [--root <dir>] [--db <dir>] [--json]
`)
}

async function main() {
  const { command, positional, flags } = parseArgs(process.argv)
  if (command === "--help" || command === "help" || flags.help) {
    printHelp()
    return
  }

  const root = path.resolve(typeof flags.root === "string" ? flags.root : process.cwd())
  const dbDir = typeof flags.db === "string" ? path.resolve(flags.db) : undefined
  const configPath = typeof flags.config === "string" ? path.resolve(flags.config) : undefined
  const asJson = Boolean(flags.json)

  if (command === "build") {
    const res = await buildGraph(root, { dbDir, configPath, forceFull: true })
    if (asJson) {
      console.log(JSON.stringify(res, null, 2))
    } else {
      console.log(
        `Built graph in ${res.elapsedMs}ms: ${res.filesScanned} files, ${res.symbolsCount} symbols, ${res.edgesCount} edges, ${res.routesCount} routes, ${res.e2eSpecsCount} E2E specs (gen ${res.generation})`,
      )
    }
    return
  }

  if (command === "sync") {
    const res = await syncGraph(root, { dbDir, configPath, gitHint: Boolean(flags["git-hint"]) })
    if (asJson) {
      console.log(JSON.stringify(res, null, 2))
    } else {
      console.log(
        `Synced graph in ${res.elapsedMs}ms: reparsed ${res.reparsedCount}, deleted ${res.deletedCount} (gen ${res.generation})`,
      )
    }
    return
  }

  if (command === "analyze") {
    const threshold =
      typeof flags["e2e-threshold"] === "string" ? Number(flags["e2e-threshold"]) : undefined
    const res = await analyzeBlastRadius(root, {
      dbDir,
      configPath,
      baseRef: typeof flags.base === "string" ? flags.base : undefined,
      headRef: typeof flags.head === "string" ? flags.head : undefined,
      staged: Boolean(flags.staged),
      e2eMustRunThreshold: threshold,
    })

    if (asJson) {
      const serializable = {
        ...res,
        provenance: Object.fromEntries(res.provenance.entries()),
      }
      console.log(JSON.stringify(serializable, null, 2))
      return
    }

    console.log(
      `Changed files (${res.changedFiles.length}): ${res.changedFiles.join(", ") || "(none)"}`,
    )
    console.log(
      `Fail-open: ${res.failOpen.scope}${res.failOpen.escalatedWorkspaces.length ? ` [${res.failOpen.escalatedWorkspaces.join(", ")}]` : ""}`,
    )
    console.log(`Unit tests (${res.impacted.unitTests.length}):`)
    for (const t of res.impacted.unitTests) console.log(`  - ${t}`)
    console.log(`Component tests (${res.impacted.componentTests.length}):`)
    for (const t of res.impacted.componentTests) console.log(`  - ${t}`)
    console.log(
      `Routes (${res.impacted.routes.length}): ${res.impacted.routes.join(", ") || "(none)"}`,
    )
    console.log(
      `Typecheck workspaces (${res.impacted.typecheckWorkspaces.length}): ${res.impacted.typecheckWorkspaces.join(", ") || "(none)"}`,
    )
    const prioE2e = res.e2e.filter((e) => e.tier !== "low-priority")
    console.log(`E2E prioritized (${prioE2e.length}/${res.e2e.length}):`)
    for (const e of prioE2e) {
      console.log(`  - [${e.tier}] ${e.specPath} (p=${e.probability.toFixed(3)})`)
    }
    console.log(
      `Timings: diff=${res.timingsMs.diffMs}ms sync=${res.timingsMs.syncMs}ms csr=${res.timingsMs.csrMs}ms analyze=${res.timingsMs.analyzeMs}ms e2e=${res.timingsMs.e2eMs}ms total=${res.timingsMs.totalMs}ms`,
    )
    return
  }

  if (command === "explain") {
    const target = positional[0]
    if (!target) {
      console.error("Usage: barringer explain <target>")
      process.exit(1)
    }
    const exp = await explainTarget(root, target, {
      dbDir,
      configPath,
      baseRef: typeof flags.base === "string" ? flags.base : undefined,
      headRef: typeof flags.head === "string" ? flags.head : undefined,
      staged: Boolean(flags.staged),
    })

    if (asJson) {
      console.log(JSON.stringify(exp, null, 2))
      return
    }

    console.log(`Target: ${exp.target}`)
    console.log(`Triggered: ${exp.triggered} (${exp.category})`)
    if (exp.failOpenReasons && exp.failOpenReasons.length > 0) {
      console.log("Fail-open reasons:")
      for (const r of exp.failOpenReasons) {
        console.log(`  - ${r.file} (${r.rule}${r.workspace ? `, workspace=${r.workspace}` : ""})`)
      }
    }
    if (exp.chain.length > 0) {
      console.log("Provenance chain:")
      for (const hop of exp.chain) {
        console.log(
          `  ${hop.fromFile}#${hop.fromSymbol} --[${hop.edgeKind}]--> ${hop.toFile}#${hop.toSymbol}`,
        )
      }
    }
    if (exp.e2eScore) {
      console.log(
        `E2E GBDT Score: p=${exp.e2eScore.probability} tier=${exp.e2eScore.tier} (base=${exp.e2eScore.baseScore})`,
      )
      console.log("Feature contributions:")
      const sorted = Object.entries(exp.e2eScore.contributions).sort(
        (a, b) => Math.abs(b[1]) - Math.abs(a[1]),
      )
      for (const [k, v] of sorted) {
        if (Math.abs(v) > 1e-4) {
          console.log(
            `  ${k}: ${v >= 0 ? "+" : ""}${v.toFixed(4)} (val=${exp.e2eScore.features[k as keyof typeof exp.e2eScore.features]})`,
          )
        }
      }
    }
    if (exp.mockBlockedBy && exp.mockBlockedBy.length > 0) {
      console.log(`Blocked by vi.mock() boundary: ${exp.mockBlockedBy.join(", ")}`)
    }
    return
  }

  if (command === "train") {
    const res = await trainE2eModel(root, {
      dbDir,
      historyFile: typeof flags.history === "string" ? path.resolve(flags.history) : undefined,
    })
    if (asJson) console.log(JSON.stringify(res, null, 2))
    else
      console.log(
        `Trained E2E GBDT model with ${res.samplesUsed} history samples -> ${res.modelPath}`,
      )
    return
  }

  if (command === "ingest-coverage") {
    const covFile = positional[0]
    if (!covFile) {
      console.error("Usage: barringer ingest-coverage <file>")
      process.exit(1)
    }
    const res = await ingestCoverage(root, covFile, { dbDir })
    if (asJson) console.log(JSON.stringify(res, null, 2))
    else console.log(`Ingested ${res.edgesIngested} dynamic coverage edges`)
    return
  }

  if (command === "record-ci") {
    if (typeof flags.results !== "string") {
      console.error("Usage: barringer record-ci --results <file>")
      process.exit(1)
    }
    const res = await recordCiResults(root, {
      resultsFile: flags.results,
      dbDir,
      baseRef: typeof flags.base === "string" ? flags.base : undefined,
      headRef: typeof flags.head === "string" ? flags.head : undefined,
      appendJsonlPath:
        typeof flags["append-jsonl"] === "string" ? flags["append-jsonl"] : undefined,
    })
    if (asJson) console.log(JSON.stringify(res, null, 2))
    else
      console.log(
        `Recorded ${res.pairsRecorded} CI telemetry pairs across ${res.changedFilesCount} changed files`,
      )
    return
  }

  if (command === "export-history") {
    if (typeof flags.out !== "string") {
      console.error("Usage: barringer export-history --out <file>")
      process.exit(1)
    }
    const res = await exportCoFailureHistory(root, flags.out, { dbDir })
    if (asJson) console.log(JSON.stringify(res, null, 2))
    else console.log(`Exported ${res.rowsExported} co-failure history rows -> ${flags.out}`)
    return
  }

  if (command === "import-history") {
    if (typeof flags.in !== "string") {
      console.error("Usage: barringer import-history --in <file>")
      process.exit(1)
    }
    const res = await importCoFailureHistory(root, flags.in, { dbDir })
    if (asJson) console.log(JSON.stringify(res, null, 2))
    else console.log(`Imported ${res.rowsImported} co-failure history rows <- ${flags.in}`)
    return
  }

  console.error(`Unknown command: ${command}`)
  printHelp()
  process.exit(1)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
