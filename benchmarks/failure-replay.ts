import { execFileSync } from "node:child_process"
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { analyzeBlastRadius, buildGraph } from "../packages/barringer/src/index.js"

// Ground-truth replay: for every commit where CI saw a test file fail, check out that commit,
// build the graph from its own tree, analyze merge-base..commit and report each failed file
// barringer would not have selected. Run it against a throwaway worktree: it checks out commits.

interface FailureCase {
  sha: string
  event: string
  job: string
  ws?: string
  files: string[]
  run: number
  created?: string
  /** Files whose failure the log attributes to the runner, not the code. */
  infra?: string[]
  projects?: Record<string, string>
}

type Verdict =
  "unit" | "component" | "e2e-must-run" | "e2e-high" | "e2e-low" | "missed" | "unresolved"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const DB_DIR = path.join(ROOT, ".bench-cache/failure-replay")

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

function git(cwd: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    encoding: "utf8",
    maxBuffer: 1 << 28,
  }).trim()
}

// Fork PR heads live only under refs/pull/*; GitHub serves them by SHA.
function ensureCommit(repo: string, sha: string): boolean {
  try {
    git(repo, ["cat-file", "-e", `${sha}^{commit}`])
    return true
  } catch {
    try {
      git(repo, ["fetch", "-q", "--filter=blob:none", "origin", sha])
      return true
    } catch {
      return false
    }
  }
}

// A PR run diffed against main as it was then; merged PRs share history with today's main.
function baseFor(repo: string, c: FailureCase, mainRef: string): string {
  if (c.event === "push") return git(repo, ["rev-parse", `${c.sha}^1`])
  const mainThen = c.created
    ? git(repo, ["rev-list", "-1", "--first-parent", `--before=${c.created}`, mainRef]) || mainRef
    : mainRef
  return git(repo, ["merge-base", c.sha, mainThen])
}

/** The workspace dir whose package name, or dir name, is a Vitest project badge. */
function projectWorkspace(
  repo: string,
  sha: string,
  tracked: string[],
  project: string,
): string | undefined {
  const manifests = tracked.filter(
    (t) => t.endsWith("/package.json") && !t.includes("node_modules/"),
  )
  const byDir = manifests.filter((m) => path.posix.basename(path.posix.dirname(m)) === project)
  for (const m of manifests) {
    try {
      const name = JSON.parse(
        execFileSync("git", ["-C", repo, "show", `${sha}:${m}`], { encoding: "utf8" }),
      ).name
      if (name === project) return path.posix.dirname(m)
    } catch {
      // unreadable manifest: not a candidate
    }
  }
  return byDir.length === 1 ? path.posix.dirname(byDir[0]!) : undefined
}

function resolveFile(tracked: string[], ws: string | undefined, file: string): string | null {
  if (ws && tracked.includes(`${ws}/${file}`)) return `${ws}/${file}`
  if (tracked.includes(file)) return file
  const hits = tracked.filter((t) => t.endsWith(`/${file}`))
  if (ws) {
    const inWs = hits.filter((h) => h.startsWith(`${ws}/`))
    if (inWs.length === 1) return inWs[0]!
  }
  return hits.length === 1 ? hits[0]! : null
}

async function main() {
  const repo = path.resolve(arg("repo") ?? "")
  const casesPath = arg("cases")
  const outPath = arg("out") ?? path.join(ROOT, ".bench-cache/failure-replay.json")
  const mainRef = arg("main-ref") ?? "origin/main"
  const only = arg("only")?.split(",")
  if (!repo || !casesPath) {
    console.error(
      "Usage: tsx benchmarks/failure-replay.ts --repo <throwaway worktree> --cases <cases.json> [--out f] [--only sha]",
    )
    process.exit(1)
  }
  if (git(repo, ["status", "--porcelain", "--untracked-files=no"]) !== "") {
    throw new Error("Replay repo has tracked changes; use a throwaway worktree")
  }

  const cases: FailureCase[] = JSON.parse(readFileSync(casesPath, "utf8")).filter(
    // A scheduled run tests new upstream code, not a diff, so it cannot be an escape.
    (c: FailureCase) => c.files.length > 0 && c.event !== "schedule",
  )
  const bySha = new Map<string, FailureCase[]>()
  for (const c of cases) {
    if (only && !only.some((o) => c.sha.startsWith(o))) continue
    bySha.set(c.sha, [...(bySha.get(c.sha) ?? []), c])
  }

  const rows: Array<Record<string, unknown>> = []
  let n = 0
  for (const [sha, group] of bySha) {
    n++
    if (!ensureCommit(repo, sha)) {
      rows.push({ sha, error: "commit not fetchable" })
      console.error(`[${n}/${bySha.size}] ${sha.slice(0, 8)} not fetchable`)
      continue
    }
    git(repo, ["checkout", "-q", "--detach", "-f", sha])
    const base = baseFor(repo, group[0]!, mainRef)
    if (base === sha) {
      rows.push({ sha, base, error: "no diff" })
      continue
    }
    const tracked = git(repo, ["ls-files"]).split("\n")
    rmSync(DB_DIR, { recursive: true, force: true })
    mkdirSync(DB_DIR, { recursive: true })
    let res
    try {
      await buildGraph(repo, { dbDir: DB_DIR, forceFull: true })
      res = await analyzeBlastRadius(repo, {
        dbDir: DB_DIR,
        baseRef: base,
        headRef: sha,
        skipSync: true,
      })
    } catch (err) {
      rows.push({ sha, base, error: String(err).slice(0, 500) })
      console.error(`[${n}/${bySha.size}] ${sha.slice(0, 8)} ERROR ${String(err).slice(0, 200)}`)
      continue
    }
    const unit = new Set(res.impacted.unitTests)
    const comp = new Set(res.impacted.componentTests)
    const e2e = new Map(res.e2e.map((e) => [e.specPath, e.tier]))
    const seen = new Set<string>()
    for (const c of group) {
      for (const f of c.files) {
        const project = c.projects?.[f]
        const ws = c.ws ?? (project ? projectWorkspace(repo, sha, tracked, project) : undefined)
        const p = resolveFile(tracked, ws, f)
        const key = `${c.job}|${p ?? f}`
        if (seen.has(key)) continue
        seen.add(key)
        let verdict: Verdict
        if (!p) verdict = "unresolved"
        else if (unit.has(p)) verdict = "unit"
        else if (comp.has(p)) verdict = "component"
        else if (e2e.has(p))
          verdict =
            `e2e-${e2e.get(p) === "must-run" ? "must-run" : e2e.get(p) === "high-priority" ? "high" : "low"}` as Verdict
        else verdict = "missed"
        rows.push({
          sha,
          base,
          run: c.run,
          job: c.job,
          created: c.created,
          file: p ?? f,
          infra: c.infra?.includes(f) ?? false,
          verdict,
          failOpen: res.failOpen.scope,
          changed: res.changedFiles.length,
        })
      }
    }
    const missed = rows.filter(
      (r) => r.sha === sha && (r.verdict === "missed" || r.verdict === "e2e-low"),
    ).length
    console.error(
      `[${n}/${bySha.size}] ${sha.slice(0, 8)} scope=${res.failOpen.scope} changed=${res.changedFiles.length} missed=${missed}`,
    )
    writeFileSync(outPath, JSON.stringify(rows, null, 1))
  }

  const tally: Record<string, number> = {}
  for (const r of rows)
    tally[String(r.verdict ?? "error")] = (tally[String(r.verdict ?? "error")] ?? 0) + 1
  writeFileSync(outPath, JSON.stringify(rows, null, 1))
  console.log(
    JSON.stringify(
      { commits: bySha.size, failedFiles: rows.length, tally, ...firstFailures(rows) },
      null,
      2,
    ),
  )
}

const SELECTED = new Set(["unit", "component", "e2e-must-run", "e2e-high"])

// A test that keeps failing on later commits was broken by the first one; only that one can escape.
export function firstFailures(rows: Array<Record<string, unknown>>): {
  firstFailureTally: Record<string, number>
  escapes: Array<{ sha: string; file: string; verdict: string; recurring: boolean }>
} {
  const first = new Map<string, Record<string, unknown>>()
  const failingCommits = new Map<string, Set<string>>()
  for (const r of rows) {
    if (r.verdict && !r.infra) {
      const set = failingCommits.get(String(r.file)) ?? new Set<string>()
      failingCommits.set(String(r.file), set.add(String(r.sha)))
    }
    if (!r.verdict || r.infra) continue
    const prev = first.get(String(r.file))
    if (!prev || String(r.created ?? "") < String(prev.created ?? "")) first.set(String(r.file), r)
  }
  const firstFailureTally: Record<string, number> = {}
  const escapes: Array<{ sha: string; file: string; verdict: string; recurring: boolean }> = []
  for (const r of first.values()) {
    const v = String(r.verdict)
    firstFailureTally[v] = (firstFailureTally[v] ?? 0) + 1
    // Failing on 3+ other commits too points at the environment or a flake, not this diff.
    const recurring = (failingCommits.get(String(r.file))?.size ?? 0) >= 4
    if (!SELECTED.has(v))
      escapes.push({ sha: String(r.sha), file: String(r.file), verdict: v, recurring })
  }
  return { firstFailureTally, escapes }
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1])))
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
