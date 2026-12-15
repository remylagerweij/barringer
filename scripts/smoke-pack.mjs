// Installs the packed tarball into a fresh project and runs the CLI and the API against a git repo,
// so a broken `files`, `bin` or dependency list fails here instead of for the first user.
import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

const pkgDir = path.resolve(fileURLToPath(import.meta.url), "../../packages/barringer")
const work = mkdtempSync(path.join(tmpdir(), "barringer-smoke-"))
const run = (cmd, args, cwd) =>
  execFileSync(cmd, args, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] })
const write = (root, files) => {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(root, rel)), { recursive: true })
    writeFileSync(path.join(root, rel), content)
  }
}

try {
  const tarball = run("npm", ["pack", "--silent", "--pack-destination", work], pkgDir)
    .trim()
    .split("\n")
    .pop()
  const consumer = path.join(work, "consumer")
  write(consumer, {
    "package.json": JSON.stringify({ name: "consumer", private: true, type: "module" }),
  })
  run("npm", ["install", "--silent", "--no-audit", "--no-fund", path.join(work, tarball)], consumer)

  const repo = path.join(work, "repo")
  write(repo, {
    "package.json": JSON.stringify({ name: "r", private: true, workspaces: ["packages/*"] }),
    "packages/a/package.json": JSON.stringify({ name: "a", type: "module" }),
    "packages/a/src/sum.ts": "export const sum = (a: number, b: number) => a + b\n",
    "packages/a/src/sum.test.ts":
      'import { sum } from "./sum"\nit("sums", () => expect(sum(1, 2)).toBe(3))\n',
  })
  const git = (...a) =>
    run("git", ["-c", "user.email=smoke@example.com", "-c", "user.name=smoke", ...a], repo)
  git("init", "-q")
  git("add", "-A")
  git("commit", "-q", "-m", "base")
  write(repo, { "packages/a/src/sum.ts": "export const sum = (a: number, b: number) => b + a\n" })
  git("commit", "-qam", "change")

  const bin = path.join(consumer, "node_modules/.bin/barringer")
  const db = path.join(work, "db")
  const res = JSON.parse(
    run(
      bin,
      ["analyze", "--root", repo, "--db", db, "--base", "HEAD~1", "--head", "HEAD", "--json"],
      consumer,
    ),
  )
  const units = res.impacted?.unitTests ?? []
  if (!units.includes("packages/a/src/sum.test.ts"))
    throw new Error(`CLI did not select sum.test.ts: ${JSON.stringify(units)}`)

  const api = run(
    "node",
    [
      "--input-type=module",
      "-e",
      'const m = await import("barringer"); console.log(typeof m.analyzeBlastRadius)',
    ],
    consumer,
  ).trim()
  if (api !== "function") throw new Error(`barringer export analyzeBlastRadius is ${api}`)
  console.log(`smoke ok: ${tarball}`)
} finally {
  rmSync(work, { recursive: true, force: true })
}
