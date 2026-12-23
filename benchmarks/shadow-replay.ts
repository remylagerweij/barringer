import { execFile, execFileSync } from "node:child_process"
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { promisify } from "node:util"
import type { BlastRadiusResult } from "../packages/barringer/src/index.js"
import { analyzeBlastRadius, buildGraph } from "../packages/barringer/src/index.js"

// Re-plans stored shadow runs (barringer-plan.json + meta.txt) at their own commit, once per config
// variant, and checks each plan against the stored one and against the files CI saw fail.

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const CACHE = path.join(ROOT, ".bench-cache/shadow-replay")
const SELF = fileURLToPath(import.meta.url)

interface PlanSummary {
  scope: string
  reasons: Array<{ file: string; rule: string; workspace?: string }>
  unit: string[]
  component: string[]
  /** Specs that are not low-priority, i.e. the ones a planner would run. */
  e2e: string[]
  e2eTotal: number
}
interface Row {
  run: string
  pr: string
  base: string
  head: string
  changed: number
  storedVersion: string
  stored: PlanSummary
  variants: Record<string, PlanSummary & { missed: string[]; diffFromStored: number }>
  failing: string[]
}
type Plan = Pick<BlastRadiusResult, "failOpen" | "impacted" | "e2e">

function args(name: string): string[] {
  return process.argv.flatMap((a, i) => (a === `--${name}` ? [process.argv[i + 1]!] : []))
}

function git(cwd: string, argv: string[]): string {
  return execFileSync("git", argv, { cwd, encoding: "utf8", maxBuffer: 1 << 28 }).trim()
}

function summarize(p: Plan): PlanSummary {
  return {
    scope: p.failOpen.scope,
    reasons: p.failOpen.reasons,
    unit: p.impacted.unitTests,
    component: p.impacted.componentTests,
    e2e: p.e2e
      .filter((e) => e.tier !== "low-priority")
      .map((e) => e.specPath)
      .sort(),
    e2eTotal: p.e2e.length,
  }
}

function symmetricDiff(a: PlanSummary, b: PlanSummary): number {
  const key = (p: PlanSummary) => new Set([...p.unit, ...p.component, ...p.e2e])
  const [x, y] = [key(a), key(b)]
  return [...x].filter((f) => !y.has(f)).length + [...y].filter((f) => !x.has(f)).length
}

function readArtifact(dir: string): { meta: Record<string, string>; plan: Plan } | null {
  const inner = readdirSync(dir)
    .map((d) => path.join(dir, d))
    .find((d) => existsSync(path.join(d, "meta.txt")))
  if (!inner) return null
  const meta = Object.fromEntries(
    readFileSync(path.join(inner, "meta.txt"), "utf8")
      .split("\n")
      .filter((l) => l.includes("="))
      .map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]),
  )
  const plan = JSON.parse(readFileSync(path.join(inner, "barringer-plan.json"), "utf8")) as Plan
  return { meta, plan }
}

async function replay(worktree: string, artifacts: string, runs: string[]): Promise<Row[]> {
  const variants = args("variant").map((v) => v.split("=") as [string, string | undefined])
  const failures = args("failures")[0]
  const failing: Record<string, string[]> = failures
    ? JSON.parse(readFileSync(failures, "utf8"))
    : {}
  const dbDir = `${worktree}.db`
  const rows: Row[] = []
  for (const run of runs) {
    const art = readArtifact(path.join(artifacts, run))
    if (!art) continue
    const { base, head, pr, barringer } = art.meta
    git(worktree, ["checkout", "-q", "--detach", "-f", head!])
    rmSync(dbDir, { recursive: true, force: true })
    mkdirSync(dbDir, { recursive: true })
    await buildGraph(worktree, { dbDir, forceFull: true })
    const stored = summarize(art.plan)
    const row: Row = {
      run,
      pr: pr ?? "",
      base: base!,
      head: head!,
      changed: 0,
      storedVersion: barringer ?? "",
      stored,
      variants: {},
      failing: failing[run] ?? [],
    }
    // "default" ignores any config the commit carries, so every variant differs by its own file only.
    for (const [name, config] of [["default", undefined] as [string, undefined], ...variants]) {
      const res = await analyzeBlastRadius(worktree, {
        dbDir,
        baseRef: base,
        headRef: head,
        configPath: config ?? path.join(worktree, "no-such-config.json"),
        skipSync: true,
      })
      const s = summarize(res)
      const selected = new Set([...s.unit, ...s.component, ...s.e2e])
      row.changed = res.changedFiles.length
      row.variants[name] = {
        ...s,
        missed: row.failing.filter((f) => !selected.has(f)),
        diffFromStored: symmetricDiff(s, stored),
      }
    }
    rows.push(row)
    console.error(`${run} ${name(row)}`)
  }
  return rows
}

function name(r: Row): string {
  return Object.entries(r.variants)
    .map(
      ([k, v]) =>
        `${k}[${v.scope} u${v.unit.length} c${v.component.length} e${v.e2e.length}/${v.e2eTotal} missed=${v.missed.length} Δstored=${v.diffFromStored}]`,
    )
    .join(" ")
}

async function main() {
  const [repo] = args("repo")
  const [artifacts] = args("artifacts")
  const out = args("out")[0] ?? path.join(CACHE, "report.json")
  if (!repo || !artifacts) {
    console.error(
      "Usage: tsx benchmarks/shadow-replay.ts --repo <git repo> --artifacts <dir of run-id dirs> [--variant name=config.json]… [--failures run-to-files.json] [--only id,id] [--workers 4] [--out f]",
    )
    process.exit(1)
  }
  const workerRuns = args("worker-runs")[0]
  if (workerRuns) {
    const rows = await replay(args("worktree")[0]!, artifacts, workerRuns.split(","))
    writeFileSync(out, JSON.stringify(rows))
    return
  }
  const only = args("only")[0]?.split(",")
  const runs = (only ?? readdirSync(artifacts))
    .filter((d) => existsSync(path.join(artifacts, d)) && /^\d+$/.test(d))
    .sort()
  const workers = Math.min(Number(args("workers")[0] ?? 4), runs.length)
  mkdirSync(CACHE, { recursive: true })
  const parts = await Promise.all(
    Array.from({ length: workers }, async (_, w) => {
      const worktree = path.join(CACHE, `wt-${process.pid}-${w}`)
      const partOut = `${worktree}.json`
      git(repo, ["worktree", "add", "-q", "--detach", "--no-checkout", worktree, "HEAD"])
      try {
        const mine = runs.filter((_r, i) => i % workers === w).join(",")
        const { stderr } = await promisify(execFile)(
          process.execPath,
          [
            ...process.execArgv,
            SELF,
            ...process.argv.slice(2).filter((_a, i, l) => l[i] !== "--out" && l[i - 1] !== "--out"),
            ...["--worktree", worktree, "--worker-runs", mine, "--out", partOut],
          ],
          { maxBuffer: 1 << 28 },
        )
        process.stderr.write(stderr)
        return JSON.parse(readFileSync(partOut, "utf8")) as Row[]
      } finally {
        git(repo, ["worktree", "remove", "--force", worktree])
        rmSync(partOut, { force: true })
        rmSync(`${worktree}.db`, { recursive: true, force: true })
      }
    }),
  )
  const rows = parts.flat().sort((a, b) => a.run.localeCompare(b.run))
  mkdirSync(path.dirname(out), { recursive: true })
  writeFileSync(out, JSON.stringify(rows, null, 1))

  const summary: Record<string, unknown> = {}
  for (const v of Object.keys(rows[0]?.variants ?? {})) {
    const ps = rows.map((r) => r.variants[v]!)
    const sum = (f: (p: (typeof ps)[number]) => number) => ps.reduce((a, p) => a + f(p), 0)
    summary[v] = {
      scopes: Object.fromEntries(
        ["none", "scoped", "global"].map((s) => [s, ps.filter((p) => p.scope === s).length]),
      ),
      unit: sum((p) => p.unit.length),
      component: sum((p) => p.component.length),
      e2e: sum((p) => p.e2e.length),
      failingSelected: `${rows.reduce((a, r) => a + r.failing.length, 0) - sum((p) => p.missed.length)}/${rows.reduce((a, r) => a + r.failing.length, 0)}`,
      missed: rows.flatMap((r) => r.variants[v]!.missed.map((f) => `${r.run} ${f}`)),
      plansEqualToStored: ps.filter((p) => p.diffFromStored === 0).length,
    }
  }
  console.log(JSON.stringify({ runs: rows.length, summary }, null, 2))
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
