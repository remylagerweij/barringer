import { execFile } from "node:child_process"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import path from "node:path"
import { promisify } from "node:util"

// Builds the input of failure-replay.ts from a GitHub repository's failed Actions runs: every
// failed test job, the test files its log reports as failing, and which of those failures look
// like the runner's fault rather than the code's. Needs an authenticated `gh`; reads only.

const run = promisify(execFile)

interface Run {
  databaseId: number
  headSha: string
  headBranch: string
  event: string
  createdAt: string
  workflowName: string
}

export interface CollectedCase {
  run: number
  sha: string
  branch: string
  event: string
  created: string
  job: string
  files: string[]
  infra: string[]
  errors: Record<string, string[]>
  /** Vitest project badge per file, when the log printed one. */
  projects: Record<string, string>
}

const SPEC =
  /([\w@.[\]()+-]+(?:[\\/][\w@.[\]()+-]+)*\.(?:test|spec)\.(?:tsx|ts|mts|cts|jsx|js|mjs|cjs))(?![\w])/
const INFRA =
  /ECONNREFUSED|ETIMEDOUT|ECONNRESET|EAI_AGAIN|Executable doesn't exist|browserType\.launch|hung and was killed|ENOSPC|out of memory|heap out of memory|socket hang up|rate limit|Process from config\.webServer/i
const ERROR_LINE =
  /Error|expect|Expected|Received|Timeout|timed out|toBe|toHave|toEqual|Cannot|not defined|failed to|ENOENT|Executable/i

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 ? process.argv[i + 1] : undefined
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

// The Actions endpoints keep their own hourly quota, which `gh api rate_limit` does not show; when
// it runs out, wait for the reset time the endpoint itself reports.
async function actionsQuotaReset(repo: string): Promise<number | null> {
  try {
    await run("gh", ["api", "-i", `repos/${repo}/actions/runs?per_page=1`], { maxBuffer: 1 << 24 })
    return null
  } catch (err) {
    const text = String((err as { stdout?: string }).stdout ?? "")
    const reset = text.match(/x-ratelimit-reset:\s*(\d+)/i)
    return reset ? Number(reset[1]) * 1000 : null
  }
}

async function gh(args: string[], repo: string): Promise<string> {
  for (let attempt = 0; ; attempt++) {
    try {
      const { stdout } = await run("gh", args, { maxBuffer: 1 << 28 })
      return stdout
    } catch (err) {
      const text = String((err as { stderr?: string }).stderr ?? err)
      if (attempt >= 8 || !/rate limit|HTTP 429/i.test(text)) throw err
      const reset = await actionsQuotaReset(repo)
      const waitMs = reset ? Math.max(reset - Date.now(), 0) + 10_000 : 30_000 * 2 ** attempt
      console.error(`rate limited; waiting ${Math.round(waitMs / 1000)}s`)
      await sleep(waitMs)
    }
  }
}

function strip(line: string): string {
  return line
    .replace(/^.*?\d{4}-\d\d-\d\dT[\d:.]+Z ?/, "")
    .replace(/(?:\x1b|\^\[)\[[0-9;]*m/g, "")
    .replace(/^(\s*(?:FAIL|❯|×|✗|✘)\s+)(?:\|[\w-]+\|\s+|(?:chromium|firefox|webkit)\s+)/, "$1")
}

export function failingFiles(log: string): {
  files: string[]
  infra: string[]
  errors: Record<string, string[]>
  projects: Record<string, string>
} {
  const lines = log.split("\n").map(strip)
  const projects: Record<string, string> = {}
  const files = new Set<string>()
  const infra = new Set<string>()
  const errors: Record<string, string[]> = {}
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!
    let file: string | undefined
    let m: RegExpMatchArray | null
    // Vitest prints a project badge (`FAIL  unit  src/a.test.ts`) before the path, so search the line.
    let badged: string | undefined
    if ((m = l.match(/^\s*(?:FAIL|×|✗|✘)\s+(.*)$/))) badged = m[1]
    else if ((m = l.match(/^\s*\d+\)\s+\[[\w-]+\]\s+›\s+(\S+?):\d+:\d+/))) file = m[1]
    else if ((m = l.match(/^\s*❯\s+(.*?)\s+\(\d+ tests?.*failed/))) badged = m[1]
    if (badged) {
      const spec = badged.match(SPEC)
      file = spec?.[1]
      const badge = spec ? badged.slice(0, spec.index).trim() : ""
      if (file && /^[@\w][\w@./:-]*$/.test(badge)) projects[file.replace(/\\/g, "/")] = badge
    }
    if (!file) continue
    file = file.replace(/\\/g, "/")
    files.add(file)
    const ctx = lines.slice(i, i + 20)
    if (ctx.some((c) => INFRA.test(c))) infra.add(file)
    errors[file] ??= ctx
      .filter((c) => ERROR_LINE.test(c))
      .slice(0, 3)
      .map((c) => c.trim().slice(0, 200))
  }
  // A log whose only failure is infrastructural names no files; it still taints every file it names.
  if (lines.some((l) => INFRA.test(l)) && infra.size === 0 && files.size > 0 && files.size <= 2)
    for (const f of files) infra.add(f)
  return { files: [...files], infra: [...infra], errors, projects }
}

// Lint, release, bot, security and docs workflows fail for reasons replay cannot judge. Names of
// test workflows vary too much to match (`CI`, `PR`, `module`), so the log parse decides the rest.
const NON_TEST_WORKFLOW =
  /lint|autofix|format|release|publish|deploy|docs?\b|stale|label|semantic|renovate|dependabot|codeql|security|analysis|preview|bench|size|triage|welcome|lock|pkg\.pr|reproduction|title|comment|repl/i

/** Splits a run's `--log-failed` output (`job<TAB>step<TAB>line`) into one log per job. */
export function splitRunLog(log: string): Map<string, string> {
  const byJob = new Map<string, string[]>()
  for (const line of log.split("\n")) {
    const tab = line.indexOf("\t")
    if (tab < 0) continue
    const job = line.slice(0, tab)
    const rest = line.slice(line.indexOf("\t", tab + 1) + 1)
    let lines = byJob.get(job)
    if (!lines) byJob.set(job, (lines = []))
    lines.push(rest)
  }
  return new Map([...byJob].map(([job, lines]) => [job, lines.join("\n")]))
}

async function main() {
  const repo = arg("repo")
  const out = arg("out")
  const limit = arg("limit") ?? "300"
  const include = arg("workflow-match") ? new RegExp(arg("workflow-match") as string, "i") : null
  if (!repo || !out) {
    console.error(
      "Usage: tsx benchmarks/collect-ci-failures.ts --repo owner/name --out <dir> [--limit 300] [--workflow-match <regex>]",
    )
    process.exit(1)
  }
  mkdirSync(path.join(out, "logs"), { recursive: true })

  const runsPath = path.join(out, "runs.json")
  const allRuns: Run[] = existsSync(runsPath)
    ? JSON.parse(readFileSync(runsPath, "utf8"))
    : JSON.parse(
        await gh(
          [
            "run",
            "list",
            "--repo",
            repo,
            "--status",
            "failure",
            "--limit",
            limit,
            "--json",
            "databaseId,headSha,headBranch,event,createdAt,workflowName",
          ],
          repo,
        ),
      )
  writeFileSync(runsPath, JSON.stringify(allRuns))
  const runs = allRuns.filter((r) =>
    include ? include.test(r.workflowName) : !NON_TEST_WORKFLOW.test(r.workflowName),
  )
  console.error(
    `${repo}: ${runs.length}/${allRuns.length} failed runs in test workflows: ${[...new Set(runs.map((r) => r.workflowName))].join(", ")}`,
  )

  // One request per run, sequential: bursts trip GitHub's secondary rate limit.
  for (const r of runs) {
    const p = path.join(out, "logs", `${r.databaseId}.log`)
    if (existsSync(p) && !readFileSync(p, "utf8").startsWith("ERROR")) continue
    try {
      writeFileSync(
        p,
        await gh(["run", "view", String(r.databaseId), "--repo", repo, "--log-failed"], repo),
      )
    } catch (err) {
      writeFileSync(p, `ERROR ${String((err as { stderr?: string }).stderr ?? err).slice(0, 300)}`)
    }
  }

  const cases: CollectedCase[] = []
  let logErrors = 0
  for (const r of runs) {
    const log = readFileSync(path.join(out, "logs", `${r.databaseId}.log`), "utf8")
    if (log.startsWith("ERROR")) {
      logErrors++
      continue
    }
    for (const [job, jobLog] of splitRunLog(log)) {
      const parsed = failingFiles(jobLog)
      if (parsed.files.length === 0) continue
      cases.push({
        run: r.databaseId,
        sha: r.headSha,
        branch: r.headBranch,
        event: r.event,
        created: r.createdAt,
        job: `${r.workflowName} / ${job}`,
        ...parsed,
      })
    }
  }
  writeFileSync(path.join(out, "cases.json"), JSON.stringify(cases, null, 1))
  console.log(
    JSON.stringify({
      failedRuns: allRuns.length,
      testRuns: runs.length,
      logErrors,
      jobsWithFiles: cases.length,
      commits: new Set(cases.map((c) => c.sha)).size,
      files: cases.reduce((n, c) => n + c.files.length, 0),
    }),
  )
}

if (process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1])))
  main().catch((err) => {
    console.error(err)
    process.exit(1)
  })
