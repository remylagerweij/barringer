import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach } from "vitest"

const repos: string[] = []

export function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
}

export function write(repo: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
    writeFileSync(path.join(repo, rel), content)
  }
}

export function commit(repo: string, message: string): string {
  git(repo, "add", "-A")
  git(repo, "commit", "-q", "-m", message)
  return git(repo, "rev-parse", "HEAD")
}

export function makeRepo(files: Record<string, string>): {
  repo: string
  db: string
  base: string
} {
  const repo = mkdtempSync(path.join(tmpdir(), "br-fn-"))
  repos.push(repo)
  git(repo, "init", "-q", "-b", "main")
  git(repo, "config", "user.email", "t@e.com")
  git(repo, "config", "user.name", "T")
  write(repo, {
    "package.json": JSON.stringify({
      name: "root",
      private: true,
      workspaces: ["apps/*", "packages/*"],
    }),
    ".gitignore": ".barringer/\n",
    "packages/ui/package.json": JSON.stringify({
      name: "@x/ui",
      version: "1.0.0",
    }),
    "apps/web/package.json": JSON.stringify({
      name: "@x/web",
      version: "1.0.0",
      dependencies: { "@x/ui": "*" },
    }),
    ...files,
  })
  const base = commit(repo, "init")
  return { repo, db: path.join(repo, ".barringer"), base }
}

afterEach(() => {
  for (const r of repos.splice(0)) rmSync(r, { recursive: true, force: true })
})
