import { execFileSync, spawn } from "node:child_process"
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { analyzeBlastRadius, buildGraph } from "../packages/barringer/src/index.js"

// mutation-oracle.ts for a real repository: runs every listed Vitest suite in full against each
// mutant and asks whether each test file that fails was selected, once per config variant.

interface Mutant {
  id: string
  area: string
  file: string
  find: string
  replace: string
}
interface Suite {
  name: string
  cwd: string
  args: string[]
  stage: number
}
interface VariantResult {
  scope: string
  unit: number
  component: number
  e2e: number
  escaped: string[]
}
interface Result {
  id: string
  area: string
  file: string
  killedBy: string[]
  /** Every file that failed, with its suite, before flake checks: `--replan` input. */
  failed: Record<string, string>
  /** Escape candidates that passed on a rerun with the mutant, or failed without it. */
  flaky: string[]
  variants: Record<string, VariantResult>
}

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..")

function args(name: string): string[] {
  return process.argv.flatMap((a, i) => (a === `--${name}` ? [process.argv[i + 1]!] : []))
}

const repo = realpathSync(path.resolve(args("repo")[0] ?? "."))
const work = path.join(ROOT, ".bench-cache/repo-mutation", path.basename(repo))
const suites: Suite[] = JSON.parse(readFileSync(args("suites")[0]!, "utf8"))
const variants = args("variant").map((v) => v.split("=") as [string, string])

function vitest(suite: Suite, extra: string[] = []): Promise<string[]> {
  const out = path.join(work, `${suite.name}.json`)
  rmSync(out, { force: true })
  return new Promise((resolve, reject) => {
    const child = spawn(
      "npx",
      ["vitest", ...suite.args.map((a) => a.replace("{out}", out)), ...extra],
      { cwd: path.join(repo, suite.cwd), stdio: "ignore" },
    )
    child.on("exit", () => {
      // No report means the run died before testing anything, which must never read as "all green".
      if (!existsSync(out)) return reject(new Error(`${suite.name} wrote no report`))
      const report = JSON.parse(readFileSync(out, "utf8")) as {
        testResults: Array<{ name: string; status: string }>
      }
      if (report.testResults.length === 0) return reject(new Error(`${suite.name} ran no tests`))
      resolve([
        ...new Set(
          report.testResults
            .filter((t) => t.status === "failed")
            .map((t) => path.relative(repo, t.name).split(path.sep).join("/")),
        ),
      ])
    })
  })
}

async function runAll(): Promise<Map<string, Suite>> {
  const failed = new Map<string, Suite>()
  for (const stage of [...new Set(suites.map((s) => s.stage))].sort())
    await Promise.all(
      suites
        .filter((s) => s.stage === stage)
        .map(async (s) => {
          for (const f of await vitest(s)) failed.set(f, s)
        }),
    )
  return failed
}

const failsAlone = async (suite: Suite, file: string): Promise<boolean> =>
  (await vitest(suite, [path.relative(suite.cwd, file)])).includes(file)

async function main() {
  const dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], {
    cwd: repo,
    encoding: "utf8",
  })
  if (dirty.trim()) throw new Error("Repo has tracked changes; use a throwaway worktree")
  const only = args("only")[0]?.split(",")
  const mutants = (JSON.parse(readFileSync(args("mutants")[0]!, "utf8")) as Mutant[]).filter(
    (m) => !only || only.includes(m.id),
  )
  const out = args("out")[0] ?? path.join(work, "report.json")
  mkdirSync(work, { recursive: true })

  const baselinePath = args("baseline")[0] ?? path.join(work, "baseline.json")
  if (!existsSync(baselinePath)) {
    const runs = [await runAll(), await runAll()]
    writeFileSync(baselinePath, JSON.stringify([...new Set(runs.flatMap((r) => [...r.keys()]))]))
  }
  const baseline = new Set<string>(JSON.parse(readFileSync(baselinePath, "utf8")))
  console.error(
    `baseline: ${baseline.size} files fail without a mutant: ${[...baseline].join(" ")}`,
  )

  // A changed engine or config selects differently but fails the same tests: replan reuses the kills.
  const replanPath = args("replan")[0]
  const replan: Result[] | undefined = replanPath
    ? JSON.parse(readFileSync(replanPath, "utf8"))
    : undefined

  const cleanDb = path.join(work, "db-clean")
  const runDb = path.join(work, "db-run")
  await buildGraph(repo, { dbDir: cleanDb, forceFull: true })

  const results: Result[] = existsSync(out) ? JSON.parse(readFileSync(out, "utf8")) : []
  for (const m of mutants) {
    if (results.some((r) => r.id === m.id)) continue
    const earlier = replan?.find((r) => r.id === m.id)
    if (replan && !earlier) continue
    const target = path.join(repo, m.file)
    const original = readFileSync(target, "utf8")
    if (original.split(m.find).length !== 2)
      throw new Error(`${m.id}: pattern is not unique in ${m.file}`)
    const result: Result = { ...m, killedBy: [], failed: {}, flaky: [], variants: {} }
    delete (result as Partial<Mutant>).find
    delete (result as Partial<Mutant>).replace
    try {
      writeFileSync(
        target,
        original.replace(m.find, () => m.replace),
      )
      const selected = new Map<string, Set<string>>()
      for (const [name, config] of [["default", "no-such-config.json"], ...variants]) {
        rmSync(runDb, { recursive: true, force: true })
        cpSync(cleanDb, runDb, { recursive: true })
        const res = await analyzeBlastRadius(repo, { dbDir: runDb, configPath: config! })
        const { unitTests, componentTests } = res.impacted
        selected.set(name!, new Set([...unitTests, ...componentTests]))
        result.variants[name!] = {
          scope: res.failOpen.scope,
          unit: unitTests.length,
          component: componentTests.length,
          e2e: res.e2e.filter((e) => e.tier !== "low-priority").length,
          escaped: [],
        }
      }
      const failed = earlier
        ? new Map(
            Object.entries(earlier.failed).map(([f, name]) => [
              f,
              suites.find((s) => s.name === name)!,
            ]),
          )
        : await runAll()
      for (const f of baseline) failed.delete(f)
      result.failed = Object.fromEntries([...failed].map(([f, s]) => [f, s.name]))
      const suspects = [...failed].filter(([f]) => [...selected.values()].some((s) => !s.has(f)))
      const real = new Set(failed.keys())
      for (const [f, suite] of suspects) {
        const again = (await failsAlone(suite, f)) && (await failsAlone(suite, f))
        writeFileSync(target, original)
        const cleanFails = again && (await failsAlone(suite, f))
        writeFileSync(
          target,
          original.replace(m.find, () => m.replace),
        )
        if (again && !cleanFails) continue
        real.delete(f)
        result.flaky.push(f)
      }
      result.killedBy = [...real].sort()
      for (const [name, set] of selected)
        result.variants[name]!.escaped = result.killedBy.filter((f) => !set.has(f))
    } finally {
      writeFileSync(target, original)
    }
    results.push(result)
    writeFileSync(out, JSON.stringify(results, null, 1))
    console.error(
      `${m.id} killed=${result.killedBy.length} flaky=${result.flaky.length} ${Object.entries(
        result.variants,
      )
        .map(([n, v]) => `${n}[${v.scope} u${v.unit} c${v.component} esc=${v.escaped.length}]`)
        .join(" ")}`,
    )
  }

  const kills = results.reduce((a, r) => a + r.killedBy.length, 0)
  const summary = Object.fromEntries(
    ["default", ...variants.map(([n]) => n)].map((n) => {
      const escaped = results.flatMap((r) => r.variants[n]!.escaped.map((f) => `${r.id} ${f}`))
      return [n, { recall: `${kills - escaped.length}/${kills}`, escaped }]
    }),
  )
  console.log(
    JSON.stringify(
      {
        mutants: results.length,
        killed: results.filter((r) => r.killedBy.length > 0).length,
        summary,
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
