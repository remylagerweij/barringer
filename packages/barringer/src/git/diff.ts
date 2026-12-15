import { execFileSync } from "node:child_process"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"

export interface GitChangedFile {
  relPath: string
  status: "A" | "M" | "D" | "R"
  oldRelPath?: string
}

export interface GitDiffOptions {
  baseRef?: string | null
  headRef?: string | null
  staged?: boolean
}

function runGit(repoRoot: string, args: string[]): string {
  return execFileSync("git", args, {
    cwd: repoRoot,
    encoding: "utf8",
    maxBuffer: 32 * 1024 * 1024,
    stdio: ["ignore", "pipe", "pipe"],
  })
}

export function resolveCommit(repoRoot: string, ref: string): string | null {
  try {
    return runGit(repoRoot, ["rev-parse", "--verify", "--quiet", `${ref}^{commit}`]).trim() || null
  } catch {
    return null
  }
}

/** The fork point of `head` from `base`, so commits that landed on `base` later are not counted. */
export function mergeBase(repoRoot: string, base: string, head: string): string | null {
  try {
    return runGit(repoRoot, ["merge-base", base, head]).trim() || null
  } catch {
    return null
  }
}

export function getChangedFiles(
  repoRoot: string,
  options: GitDiffOptions = {},
): {
  baseRef: string | null
  headRef: string | null
  changes: GitChangedFile[]
} {
  const { baseRef = null, headRef = null, staged = false } = options
  const changes = new Map<string, GitChangedFile>()

  const parseNameStatus = (out: string) => {
    for (const line of out.split("\n")) {
      const trimmed = line.trim()
      if (!trimmed) continue
      const parts = trimmed.split("\t")
      const rawStatus = parts[0]!
      if (rawStatus.startsWith("R") && parts.length >= 3) {
        const oldPath = parts[1]!
        const newPath = parts[2]!
        changes.set(oldPath, { relPath: oldPath, status: "D" })
        changes.set(newPath, {
          relPath: newPath,
          status: "A",
          oldRelPath: oldPath,
        })
      } else if (parts.length >= 2) {
        const code = rawStatus.charAt(0) as "A" | "M" | "D"
        const rel = parts[1]!
        changes.set(rel, {
          relPath: rel,
          status: code === "A" || code === "D" ? code : "M",
        })
      }
    }
  }

  if (baseRef && headRef) {
    const out = runGit(repoRoot, ["diff", "--name-status", "-z", `${baseRef}..${headRef}`]).replace(
      /\0/g,
      "\t",
    )
    // Simpler without -z for standard paths, use standard --name-status with -c core.quotepath=false
    const outLines = runGit(repoRoot, [
      "-c",
      "core.quotepath=false",
      "diff",
      "--name-status",
      baseRef,
      headRef,
    ])
    void out
    parseNameStatus(outLines)
    return { baseRef, headRef, changes: [...changes.values()] }
  }

  if (baseRef) {
    const outLines = runGit(repoRoot, [
      "-c",
      "core.quotepath=false",
      "diff",
      "--name-status",
      baseRef,
    ])
    parseNameStatus(outLines)
    const untracked = runGit(repoRoot, [
      "-c",
      "core.quotepath=false",
      "ls-files",
      "--others",
      "--exclude-standard",
    ])
    for (const f of untracked.split("\n")) {
      const rel = f.trim()
      if (rel && !changes.has(rel)) changes.set(rel, { relPath: rel, status: "A" })
    }
    return { baseRef, headRef: null, changes: [...changes.values()] }
  }

  if (staged) {
    const outLines = runGit(repoRoot, [
      "-c",
      "core.quotepath=false",
      "diff",
      "--cached",
      "--name-status",
    ])
    parseNameStatus(outLines)
    return { baseRef: "HEAD", headRef: null, changes: [...changes.values()] }
  }

  // Default: working tree + staged against HEAD
  let resolvedBase: string | null = "HEAD"
  try {
    const outLines = runGit(repoRoot, [
      "-c",
      "core.quotepath=false",
      "diff",
      "--name-status",
      "HEAD",
    ])
    parseNameStatus(outLines)
  } catch {
    resolvedBase = null
  }
  const untracked = runGit(repoRoot, [
    "-c",
    "core.quotepath=false",
    "ls-files",
    "--others",
    "--exclude-standard",
  ])
  for (const f of untracked.split("\n")) {
    const rel = f.trim()
    if (rel && !changes.has(rel)) changes.set(rel, { relPath: rel, status: "A" })
  }

  return {
    baseRef: resolvedBase,
    headRef: null,
    changes: [...changes.values()],
  }
}

export function readFilesAtRefBatch(
  repoRoot: string,
  ref: string | null,
  relPaths: string[],
): Map<string, string> {
  const result = new Map<string, string>()
  if (relPaths.length === 0) return result

  if (!ref) {
    for (const rel of relPaths) {
      const abs = path.join(repoRoot, rel)
      if (!existsSync(abs)) continue
      try {
        result.set(rel, readFileSync(abs, "utf8"))
      } catch {
        // ignore unreadable
      }
    }
    return result
  }

  if (relPaths.length === 1) {
    const single = readFileAtRef(repoRoot, ref, relPaths[0]!)
    if (single !== null) result.set(relPaths[0]!, single)
    return result
  }

  try {
    const input = relPaths.map((r) => `${ref}:${r}\n`).join("")
    const out = execFileSync("git", ["cat-file", "--batch"], {
      cwd: repoRoot,
      input,
      maxBuffer: 64 * 1024 * 1024,
      stdio: ["pipe", "pipe", "pipe"],
    })

    let offset = 0
    let idx = 0
    while (offset < out.length && idx < relPaths.length) {
      const nl = out.indexOf(0x0a, offset)
      if (nl === -1) break
      const header = out.toString("utf8", offset, nl)
      offset = nl + 1
      const rel = relPaths[idx++]!
      if (header.endsWith(" missing")) {
        continue
      }
      const parts = header.split(" ")
      const byteSize = Number(parts[parts.length - 1])
      if (!Number.isFinite(byteSize) || byteSize < 0) break
      result.set(rel, out.toString("utf8", offset, offset + byteSize))
      offset += byteSize + 1 // skip trailing \n
    }
    return result
  } catch {
    for (const rel of relPaths) {
      const content = readFileAtRef(repoRoot, ref, rel)
      if (content !== null) result.set(rel, content)
    }
    return result
  }
}

export function readFileAtRef(
  repoRoot: string,
  ref: string | null,
  relPath: string,
): string | null {
  if (!ref) {
    const abs = path.join(repoRoot, relPath)
    if (!existsSync(abs)) return null
    try {
      return readFileSync(abs, "utf8")
    } catch {
      return null
    }
  }
  try {
    return execFileSync("git", ["show", `${ref}:${relPath}`], {
      cwd: repoRoot,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
      stdio: ["ignore", "pipe", "pipe"],
    })
  } catch {
    return null
  }
}
