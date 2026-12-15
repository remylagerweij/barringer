import { execFileSync } from "node:child_process"
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { analyzeBlastRadius, buildGraph } from "../packages/barringer/src/index.js"

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")
const DB_DIR = path.join(ROOT, ".bench-cache/repo-replay")

function parseArgs(): { repo: string; commits: number; configPath?: string } {
  const args = process.argv.slice(2)
  let repo = process.env.BARRINGER_REPLAY_REPO ?? ""
  let commits = 25
  let configPath: string | undefined

  for (let i = 0; i < args.length; i++) {
    const a = args[i]!
    if (a === "--repo" && args[i + 1]) {
      repo = args[++i]!
    } else if (a === "--commits" && args[i + 1]) {
      commits = Math.max(1, Number(args[++i]))
    } else if (a === "--config" && args[i + 1]) {
      configPath = path.resolve(args[++i]!)
    } else if (!a.startsWith("-") && !repo) {
      repo = a
    }
  }

  if (!repo || !existsSync(repo)) {
    console.error(
      "Usage: pnpm bench:replay -- --repo <path-to-git-monorepo> [--commits 25] [--config <file>]",
    )
    process.exit(1)
  }

  return { repo: path.resolve(repo), commits, configPath }
}

function gitStatus(cwd: string): string {
  return execFileSync("git", ["status", "--porcelain"], {
    cwd,
    encoding: "utf8",
  })
}

function getRecentCommits(cwd: string, count: number): string[] {
  const out = execFileSync(
    "git",
    ["log", `-n`, String(count + 1), "--first-parent", "--format=%H"],
    {
      cwd,
      encoding: "utf8",
    },
  )
  return out
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
}

function percentile(values: number[], p: number): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const idx = Math.min(sorted.length - 1, Math.floor((sorted.length - 1) * p))
  return +sorted[idx]!.toFixed(2)
}

async function main() {
  const { repo, commits, configPath } = parseArgs()
  const statusBefore = gitStatus(repo)

  // Each commit is analysed against a graph of its own tree, checked out in a throwaway worktree,
  // so the target repository is never touched and no commit is judged by a later commit's graph.
  const worktree = path.join(ROOT, ".bench-cache/repo-replay-worktree")
  rmSync(DB_DIR, { recursive: true, force: true })
  mkdirSync(DB_DIR, { recursive: true })
  try {
    execFileSync("git", ["worktree", "remove", "--force", worktree], {
      cwd: repo,
      stdio: "ignore",
    })
  } catch {
    // no stale worktree from an earlier run
  }
  execFileSync("git", ["worktree", "add", "--detach", worktree, "HEAD"], {
    cwd: repo,
    stdio: "ignore",
  })

  const shas = getRecentCommits(repo, commits)
  const latencies: number[] = []
  const scopes = { none: 0, scoped: 0, global: 0 }
  let totalUnit = 0
  let totalComponent = 0
  let totalE2e = 0
  let coldBuild: Awaited<ReturnType<typeof buildGraph>> | null = null

  try {
    for (let i = 0; i < shas.length - 1; i++) {
      const headRef = shas[i]!
      const baseRef = shas[i + 1]!
      execFileSync("git", ["checkout", "-q", "--detach", "-f", headRef], {
        cwd: worktree,
      })
      const built = await buildGraph(worktree, {
        dbDir: DB_DIR,
        forceFull: true,
        configPath,
      })
      coldBuild ??= built
      const res = await analyzeBlastRadius(worktree, {
        dbDir: DB_DIR,
        baseRef,
        headRef,
        configPath,
        skipSync: true,
      })
      latencies.push(res.timingsMs.totalMs)
      scopes[res.failOpen.scope]++
      totalUnit += res.impacted.unitTests.length
      totalComponent += res.impacted.componentTests.length
      totalE2e += res.e2e.filter((e) => e.tier !== "low-priority").length
    }
  } finally {
    execFileSync("git", ["worktree", "remove", "--force", worktree], {
      cwd: repo,
      stdio: "ignore",
    })
  }
  const dbSizeKB = +(statSync(path.join(DB_DIR, "graph.db")).size / 1024).toFixed(1)
  const csrSizeKB = +(statSync(path.join(DB_DIR, "graph.csr.bin")).size / 1024).toFixed(1)

  const statusAfter = gitStatus(repo)
  if (statusBefore !== statusAfter) {
    throw new Error("SAFETY VIOLATION: target repository git status changed!")
  }

  const evaluated = Math.max(1, shas.length - 1)
  console.log(
    JSON.stringify(
      {
        readOnlyVerified: true,
        commitsEvaluated: shas.length - 1,
        coldBuild,
        diskSizeKB: {
          graphDb: dbSizeKB,
          graphCsrBin: csrSizeKB,
          total: +(dbSizeKB + csrSizeKB).toFixed(1),
        },
        failOpenBreakdown: scopes,
        latencyMs: {
          median: percentile(latencies, 0.5),
          p95: percentile(latencies, 0.95),
        },
        avgImpactedPerCommit: {
          unitTests: +(totalUnit / evaluated).toFixed(2),
          componentTests: +(totalComponent / evaluated).toFixed(2),
          prioritizedE2e: +(totalE2e / evaluated).toFixed(2),
        },
      },
      null,
      2,
    ),
  )
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
