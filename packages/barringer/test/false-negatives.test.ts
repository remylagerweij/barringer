import { execFileSync } from "node:child_process"
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { afterEach, describe, expect, it } from "vitest"
import { DEFAULT_CONFIG } from "../src/config.js"
import { analyzeBlastRadius, buildGraph, GraphStore, syncGraph } from "../src/index.js"
import {
  discoverTopology,
  expandWorkspaceDirs,
  parsePnpmWorkspacePackages,
} from "../src/workspace/discovery.js"

const repos: string[] = []

function git(repo: string, ...args: string[]): string {
  return execFileSync("git", args, { cwd: repo, encoding: "utf8" }).trim()
}

function write(repo: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true })
    writeFileSync(path.join(repo, rel), content)
  }
}

function commit(repo: string, message: string): string {
  git(repo, "add", "-A")
  git(repo, "commit", "-q", "-m", message)
  return git(repo, "rev-parse", "HEAD")
}

function makeRepo(files: Record<string, string>): {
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

describe("paths a test reads without importing them", () => {
  it("selects a spec whose import.meta.glob matches a changed svg", async () => {
    const { repo, db, base } = makeRepo({
      "packages/ui/src/icons/play.svg": "<svg/>",
      "packages/ui/src/components/Icon.spec.ts": `
        const svgs = import.meta.glob("../icons/*.svg", { query: "?raw", eager: true })
        it("has icons", () => expect(Object.keys(svgs).length).toBeGreaterThan(0))
      `,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, { "packages/ui/src/icons/play.svg": "<svg><path/></svg>" })
    const head = commit(repo, "icon")
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: base,
      headRef: head,
    })
    expect(res.impacted.componentTests).toContain("packages/ui/src/components/Icon.spec.ts")
  })

  it("selects a unit test that reads a fixture through new URL(..., import.meta.url)", async () => {
    const { repo, db, base } = makeRepo({
      "packages/ui/test/fixtures/rows.json": "[1]",
      "packages/ui/test/rows.test.ts": `
        import { readFileSync } from "node:fs"
        const rows = JSON.parse(readFileSync(new URL("./fixtures/rows.json", import.meta.url), "utf8"))
        it("reads", () => expect(rows).toEqual([1]))
      `,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, { "packages/ui/test/fixtures/rows.json": "[1,2]" })
    const head = commit(repo, "fixture")
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: base,
      headRef: head,
    })
    expect(res.impacted.unitTests).toContain("packages/ui/test/rows.test.ts")
  })

  it("treats a doc-ignored .md that source code reads as a value change of that source", async () => {
    const { repo, db, base } = makeRepo({
      "apps/web/server/assets/prompts/summary.md": "Summarise.",
      "apps/web/server/utils/prompt.ts": `
        import { readFileSync } from "node:fs"
        import { join } from "node:path"
        export const prompt = () => readFileSync(join(process.cwd(), "server/assets/prompts/summary.md"), "utf8")
      `,
      "apps/web/server/utils/prompt.test.ts": `
        import { prompt } from "./prompt"
        it("loads", () => expect(prompt()).toContain("Summarise"))
      `,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, {
      "apps/web/server/assets/prompts/summary.md": "Summarize briefly.",
    })
    const head = commit(repo, "prompt")
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: base,
      headRef: head,
    })
    expect(res.impacted.unitTests).toContain("apps/web/server/utils/prompt.test.ts")
  })

  it("selects the specs that use the browser commands of a runner config that reads the changed path", async () => {
    const { repo, db, base } = makeRepo({
      "packages/ui/vitest.config.ts": `
        import { readdirSync } from "node:fs"
        import { fileURLToPath } from "node:url"
        const APPS_DIR = fileURLToPath(new URL("../../apps", import.meta.url))
        export default { test: { browser: { commands: { list: () => readdirSync(APPS_DIR) } } } }
      `,
      "packages/ui/src/components/Scan.spec.ts": `import { commands } from "vitest/browser"\nit("scans", async () => expect(await commands.list()).toBeTruthy())`,
      "packages/ui/src/components/Plain.spec.ts": `it("plain", () => expect(1).toBe(1))`,
      "apps/web/app/pages/index.vue": `<template><div>hi</div></template>`,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, {
      "apps/web/app/pages/index.vue": `<template><div>hello</div></template>`,
    })
    const head = commit(repo, "page")
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: base,
      headRef: head,
    })
    expect(res.impacted.componentTests).toContain("packages/ui/src/components/Scan.spec.ts")
    expect(res.impacted.componentTests).not.toContain("packages/ui/src/components/Plain.spec.ts")
    expect(res.failOpen.scope).toBe("none")
  })

  it("selects the spec that owns a changed screenshot baseline", async () => {
    const { repo, db, base } = makeRepo({
      "packages/ui/src/components/Badge.vue": `<template><span>b</span></template>`,
      "packages/ui/src/components/Badge.spec.ts": `import Badge from "./Badge.vue"\nit("renders", () => expect(Badge).toBeTruthy())`,
      "packages/ui/src/components/__screenshots__/Badge.spec.ts/badge-chromium.png": "png-a",
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, {
      "packages/ui/src/components/__screenshots__/Badge.spec.ts/badge-chromium.png": "png-b",
    })
    const head = commit(repo, "baseline")
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: base,
      headRef: head,
    })
    expect(res.impacted.componentTests).toContain("packages/ui/src/components/Badge.spec.ts")
  })
})

describe("tests that read a whole scope", () => {
  it("selects a test handed the repo or its workspace root when anything below it changes", async () => {
    const { repo, db, base } = makeRepo({
      "test/exports.test.ts": `
        import { resolve } from "node:path"
        import { snapshotAll } from "api-snapshots"
        snapshotAll({ cwd: resolve(import.meta.dirname, "..") })
      `,
      "apps/web/test/scan.test.ts": `
        import { join } from "node:path"
        scan(join(import.meta.dirname, ".."))
      `,
      "apps/web/test/other.test.ts": `it("o", () => expect(1).toBe(1))`,
      "apps/web/app/utils/added.ts": `export const a = 1`,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, { "apps/web/app/utils/added.ts": `export const a = 2\nexport const b = 3` })
    const head = commit(repo, "new export")
    const res = await analyzeBlastRadius(repo, { dbDir: db, baseRef: base, headRef: head })
    expect(res.impacted.unitTests).toEqual(["apps/web/test/scan.test.ts", "test/exports.test.ts"])
    expect(res.failOpen.scope).toBe("none")
  })
})

describe("tests that build a fixture workspace", () => {
  it("selects the test when a workspace the fixture depends on changes", async () => {
    const { repo, db, base } = makeRepo({
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["apps/*", "packages/*", "test/fixtures/*"],
      }),
      "packages/ui/src/button.ts": `export const button = () => "b"`,
      "apps/web/app/utils/page.ts": `export const page = 1`,
      "test/fixtures/app/package.json": JSON.stringify({
        name: "fixture-app",
        private: true,
        dependencies: { "@x/ui": "workspace:*" },
      }),
      "test/fixtures/app/app.vue": "<template><div /></template>",
      "test/ssr.test.ts": `
        const root = new URL("./fixtures/app/", import.meta.url)
        it("builds", async () => expect(await build(root)).toBeTruthy())
      `,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, { "packages/ui/src/button.ts": `export const button = () => "c"` })
    const uiHead = commit(repo, "ui")
    const res = await analyzeBlastRadius(repo, { dbDir: db, baseRef: base, headRef: uiHead })
    expect(res.impacted.unitTests).toContain("test/ssr.test.ts")

    write(repo, { "apps/web/app/utils/page.ts": `export const page = 2` })
    const webHead = commit(repo, "web")
    const web = await analyzeBlastRadius(repo, { dbDir: db, baseRef: uiHead, headRef: webHead })
    expect(web.impacted.unitTests).not.toContain("test/ssr.test.ts")
  })
})

describe("specs that run against a Playwright webServer", () => {
  it("selects the specs when a workspace the served app depends on changes", async () => {
    const { repo, db, base } = makeRepo({
      "package.json": JSON.stringify({
        name: "root",
        private: true,
        workspaces: ["apps/*", "packages/*", "e2e/fixtures/*"],
      }),
      "playwright.config.ts": `
        import { defineConfig } from "@playwright/test"
        export default defineConfig({
          testDir: "./e2e",
          webServer: { command: process.env.CMD || "pnpm -C e2e/fixtures/basic run dev", port: 3030 },
        })
      `,
      "packages/ui/src/player.ts": `export const player = () => "p"`,
      "e2e/fixtures/basic/package.json": JSON.stringify({
        name: "fixture-basic",
        private: true,
        dependencies: { "@x/ui": "workspace:*" },
      }),
      "e2e/rwd.spec.ts": `import { test } from "@playwright/test"\ntest("rwd", async ({ page }) => page.goto("/"))`,
      "apps/web/app/utils/page.ts": `export const page = 1`,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, { "packages/ui/src/player.ts": `export const player = () => "q"` })
    const uiHead = commit(repo, "ui")
    const res = await analyzeBlastRadius(repo, { dbDir: db, baseRef: base, headRef: uiHead })
    expect(res.e2e.find((e) => e.specPath === "e2e/rwd.spec.ts")?.tier).toBe("must-run")

    write(repo, { "apps/web/app/utils/page.ts": `export const page = 2` })
    const webHead = commit(repo, "web")
    const web = await analyzeBlastRadius(repo, { dbDir: db, baseRef: uiHead, headRef: webHead })
    expect(web.e2e.find((e) => e.specPath === "e2e/rwd.spec.ts")?.tier).not.toBe("must-run")
  })
})

describe("content reads stay precise", () => {
  it("does not treat a test's import specifier as a whole-file read", async () => {
    const { repo, db, base } = makeRepo({
      "apps/web/app/utils/format.ts": `export const format = (n: number) => String(n)\nexport const other = () => 1`,
      "apps/web/app/utils/format.test.ts": `import { other } from "./format"\nit("o", () => expect(other()).toBe(1))`,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, {
      "apps/web/app/utils/format.ts": `export const format = (n: number) => String(n * 2)\nexport const other = () => 1`,
    })
    const head = commit(repo, "format only")
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: base,
      headRef: head,
    })
    expect(res.impacted.unitTests).toEqual([])
  })

  it("ignores a dynamic path that names no directory and Playwright config reads", async () => {
    const { repo, db, base } = makeRepo({
      "apps/web/vitest.config.ts": `
        import { fileURLToPath } from "node:url"
        const load = (file: string) => fileURLToPath(new URL(\`./\${file}\`, import.meta.url))
        export default { test: { setupFiles: [load("setup.ts")] } }
      `,
      "apps/web/playwright.config.ts": `
        import { readFileSync } from "node:fs"
        const env = readFileSync(new URL("./.env.test", import.meta.url), "utf8")
        export default { use: { baseURL: env } }
      `,
      "apps/web/app/utils/a.test.ts": `it("a", () => expect(1).toBe(1))`,
      "docs/notes.md": "x",
      "apps/web/.env.test": "A=1",
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, { "docs/notes.md": "y" })
    const head = commit(repo, "docs")
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: base,
      headRef: head,
    })
    expect(res.impacted.unitTests).toEqual([])
    expect(res.failOpen.scope).toBe("none")
  })
})

describe("JSX test files", () => {
  it("selects .test.tsx and .spec.jsx files like their .ts counterparts", async () => {
    const { repo, db, base } = makeRepo({
      "packages/ui/src/label.ts": `export const label = (s: string) => s.trim()`,
      "packages/ui/src/__tests__/label.test.tsx": `import { label } from "../label"\nit("l", () => expect(label(" a ")).toBe("a"))`,
      "packages/ui/src/__tests__/Label.spec.jsx": `import { label } from "../label"\nit("L", () => expect(label("b")).toBe("b"))`,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, {
      "packages/ui/src/label.ts": `export const label = (s: string) => s.trim().toLowerCase()`,
    })
    const head = commit(repo, "label")
    const res = await analyzeBlastRadius(repo, { dbDir: db, baseRef: base, headRef: head })
    expect(res.impacted.unitTests).toContain("packages/ui/src/__tests__/label.test.tsx")
    expect(res.impacted.componentTests).toContain("packages/ui/src/__tests__/Label.spec.jsx")
  })
})

describe("workspace package entry points", () => {
  it("follows an export condition that points at source when the built entry is absent", async () => {
    const { repo, db, base } = makeRepo({
      "packages/ui/package.json": JSON.stringify({
        name: "@x/ui",
        version: "1.0.0",
        main: "./build/index.cjs",
        exports: {
          "@x/source": "./src/index.ts",
          import: { types: "./build/index.d.ts", default: "./build/index.js" },
        },
      }),
      "packages/ui/src/index.ts": `export { useQueries } from "./useQueries"`,
      "packages/ui/src/useQueries.ts": `export const useQueries = () => []`,
      "apps/web/test/provider.test.tsx": `import { useQueries } from "@x/ui"\nit("p", () => expect(useQueries()).toEqual([]))`,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, { "packages/ui/src/useQueries.ts": `export const useQueries = () => [1]` })
    const head = commit(repo, "queries")
    const res = await analyzeBlastRadius(repo, { dbDir: db, baseRef: base, headRef: head })
    expect(res.impacted.unitTests).toContain("apps/web/test/provider.test.tsx")
  })
})

describe("workspace discovery", () => {
  it("reads only the packages list of pnpm-workspace.yaml", () => {
    const yaml = [
      "publicHoistPattern:",
      "  - '*-loader'",
      "packages:",
      "  - packages/**",
      "  - '!packages/nuxt/test/fixture'",
      "  - test/fixtures/*/_local/*  # nested",
      "minimumReleaseAgeExclude:",
      "  - bumpp@12.3.0",
    ].join("\n")
    expect(parsePnpmWorkspacePackages(yaml)).toEqual([
      "packages/**",
      "!packages/nuxt/test/fixture",
      "test/fixtures/*/_local/*",
    ])
    expect(parsePnpmWorkspacePackages("packages: ['a/*', \"b\"]\n")).toEqual(["a/*", "b"])
  })

  it("expands recursive, nested and negated workspace globs", () => {
    const { repo } = makeRepo({
      "packages/kit/package.json": "{}",
      "packages/nuxt/package.json": "{}",
      "packages/nuxt/test/fixture/package.json": "{}",
      "packages/nuxt/node_modules/dep/package.json": "{}",
      "test/fixtures/basic/_local/mod/package.json": "{}",
    })
    expect(
      expandWorkspaceDirs(repo, [
        "packages/**",
        "!packages/nuxt/test/fixture",
        "test/fixtures/*/_local/*",
      ]),
    ).toEqual(["packages/kit", "packages/nuxt", "packages/ui", "test/fixtures/basic/_local/mod"])
  })

  it("analyses root-package code through the graph instead of failing open globally", async () => {
    const { repo, db, base } = makeRepo({
      "src/format.ts": `export const format = (n: number) => String(n)`,
      "test/format.test.ts": `import { format } from "../src/format"\nit("f", () => expect(format(1)).toBe("1"))`,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, { "src/format.ts": `export const format = (n: number) => String(n * 2)` })
    const head = commit(repo, "format")
    const res = await analyzeBlastRadius(repo, { dbDir: db, baseRef: base, headRef: head })
    expect(res.failOpen.scope).toBe("none")
    expect(res.impacted.unitTests).toEqual(["test/format.test.ts"])
  })
})

describe("test kind classification", () => {
  it("reads a testDir computed from __dirname, import.meta.url or a const, and a custom testMatch", () => {
    const { repo } = makeRepo({
      "apps/web/playwright.config.ts": `
        import path from "node:path"
        import { fileURLToPath } from "node:url"
        const smoke = "smoke"
        export default {
          testDir: path.join(__dirname, "tests", "browser"),
          testMatch: "**/*.e2e.ts",
          projects: [
            { name: "a", testDir: fileURLToPath(new URL("./flows", import.meta.url)) },
            { name: "b", testDir: smoke, testMatch: /.*\\.pw\\.ts$/ },
            { name: "c", testDir: \`./visual\` },
          ],
        }
      `,
      "apps/web/tests/browser/cart.e2e.ts": `test("c", () => {})`,
      "apps/web/flows/login.spec.ts": `test("l", () => {})`,
      "apps/web/smoke/home.pw.ts": `test("h", () => {})`,
      "apps/web/visual/page.spec.ts": `test("v", () => {})`,
      "apps/web/app/utils/cart.e2e.ts": `export const x = 1`,
    })
    const topo = discoverTopology(repo, DEFAULT_CONFIG)
    expect(topo.e2eTestDirs).toEqual([
      "apps/web/flows",
      "apps/web/smoke",
      "apps/web/tests/browser",
      "apps/web/visual",
    ])
    for (const f of [
      "apps/web/tests/browser/cart.e2e.ts",
      "apps/web/flows/login.spec.ts",
      "apps/web/smoke/home.pw.ts",
      "apps/web/visual/page.spec.ts",
    ])
      expect(topo.fileMap.get(f)?.kind, f).toBe("test_e2e")
    expect(topo.fileMap.get("apps/web/app/utils/cart.e2e.ts")?.kind).toBe("source")
  })

  it("treats specs under a Playwright testDir as E2E, outside tests/e2e", () => {
    const { repo } = makeRepo({
      "apps/web/playwright.config.ts": `
        import { defineConfig } from "@playwright/test"
        const wrap = <T>(c: T) => c
        export default defineConfig(wrap({ testDir: "./tests/api", projects: [{ name: "a", testDir: "smoke" }] }))
      `,
      "apps/web/tests/api/health.spec.ts": `import { test } from "@playwright/test"\ntest("h", () => {})`,
      "apps/web/smoke/home.spec.ts": `import { test } from "@playwright/test"\ntest("s", () => {})`,
      "apps/web/app/components/Card.spec.ts": `it("c", () => expect(1).toBe(1))`,
      "playwright.config.ts": `export default { testDir: "./apps" }`,
    })
    const topo = discoverTopology(repo, DEFAULT_CONFIG)
    expect(topo.e2eTestDirs).toEqual(["!apps/web", "apps", "apps/web/smoke", "apps/web/tests/api"])
    expect(topo.fileMap.get("apps/web/tests/api/health.spec.ts")?.kind).toBe("test_e2e")
    expect(topo.fileMap.get("apps/web/smoke/home.spec.ts")?.kind).toBe("test_e2e")
    expect(topo.fileMap.get("apps/web/app/components/Card.spec.ts")?.kind).toBe("test_component")
  })
})

describe("graph freshness", () => {
  it("rebuilds a graph cached by an older barringer instead of analysing it empty", async () => {
    const { repo, db, base } = makeRepo({
      "apps/web/app/utils/format.ts": `export const format = (n: number) => String(n)`,
      "apps/web/app/utils/format.test.ts": `import { format } from "./format"\nit("f", () => expect(format(1)).toBe("1"))`,
    })
    await buildGraph(repo, { dbDir: db })
    const old = new GraphStore(db)
    old.db.prepare("UPDATE meta SET value = '1' WHERE key = 'schema_version'").run()
    old.db.close()
    write(repo, {
      "apps/web/app/utils/format.ts": `export const format = (n: number) => String(n * 2)`,
    })
    const head = commit(repo, "format")
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: base,
      headRef: head,
      skipSync: true,
    })
    expect(res.impacted.unitTests).toEqual(["apps/web/app/utils/format.test.ts"])
  })

  it("syncs a graph cached at an older commit before analyzing base..HEAD", async () => {
    const { repo, db } = makeRepo({
      "packages/ui/src/format.ts": `export const fmt = (n: number) => String(n)`,
      "packages/ui/src/Price.ts": `export const price = (n: number) => n.toFixed(2)`,
      "packages/ui/test/Price.test.ts": `import { price } from "../src/Price"\nit("p", () => expect(price(1)).toBe("1.00"))`,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, {
      "packages/ui/src/Price.ts": `import { fmt } from "./format"\nexport const price = (n: number) => fmt(n)`,
    })
    const base = commit(repo, "price uses fmt")
    write(repo, {
      "packages/ui/src/format.ts": `export const fmt = (n: number) => n.toLocaleString("nl-NL")`,
    })
    const head = commit(repo, "fmt changes")
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: base,
      headRef: head,
    })
    expect(res.impacted.unitTests).toContain("packages/ui/test/Price.test.ts")
    const store = new GraphStore(db)
    try {
      expect(store.getGraphHead()).toBe(head)
    } finally {
      store.close()
    }
  })

  it("fails open globally when the head ref is not the checked-out commit", async () => {
    const { repo, db, base } = makeRepo({
      "packages/ui/src/a.ts": `export const a = 1`,
    })
    write(repo, { "packages/ui/src/a.ts": `export const a = 2` })
    const head = commit(repo, "a")
    git(repo, "checkout", "-q", base)
    await buildGraph(repo, { dbDir: db })
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: base,
      headRef: head,
    })
    expect(res.failOpen.scope).toBe("global")
    expect(res.failOpen.reasons.map((r) => r.rule)).toContain("head_not_checked_out")
  })

  it("sync --git-hint refreshes files modified by commits since the graph was built", async () => {
    const { repo, db } = makeRepo({
      "packages/ui/src/a.ts": `export const a = 1`,
      "packages/ui/src/b.ts": `export const b = 1`,
    })
    await buildGraph(repo, { dbDir: db })
    write(repo, {
      "packages/ui/src/b.ts": `import { a } from "./a"\nexport const b = a`,
      "packages/ui/test/b.test.ts": `import { b } from "../src/b"\nit("b", () => expect(b).toBe(1))`,
    })
    commit(repo, "b uses a")
    await syncGraph(repo, { dbDir: db, gitHint: true })
    write(repo, { "packages/ui/src/a.ts": `export const a = 3` })
    const res = await analyzeBlastRadius(repo, { dbDir: db })
    expect(res.impacted.unitTests).toContain("packages/ui/test/b.test.ts")
  })

  it("diffs from the merge-base, so commits that landed on base later are not counted", async () => {
    const { repo, db } = makeRepo({
      "packages/ui/src/a.ts": `export const a = 1`,
      "packages/ui/src/z.ts": `export const z = 1`,
    })
    git(repo, "checkout", "-q", "-b", "feature")
    write(repo, { "packages/ui/src/a.ts": `export const a = 2` })
    const head = commit(repo, "feature")
    git(repo, "checkout", "-q", "main")
    write(repo, { "packages/ui/src/z.ts": `export const z = 2` })
    commit(repo, "main moves")
    git(repo, "checkout", "-q", "feature")
    await buildGraph(repo, { dbDir: db })
    const res = await analyzeBlastRadius(repo, {
      dbDir: db,
      baseRef: "main",
      headRef: head,
    })
    expect(res.changedFiles).toEqual(["packages/ui/src/a.ts"])
  })
})
