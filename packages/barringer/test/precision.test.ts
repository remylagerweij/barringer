import { writeFileSync } from "node:fs"
import path from "node:path"
import { describe, expect, it } from "vitest"
import { loadConfig } from "../src/config.js"
import { analyzeBlastRadius, buildGraph } from "../src/index.js"
import {
  parseE2eFile,
  resolveE2eNavigation,
  visitedRouteMatches,
} from "../src/parser/e2e-routes.js"
import { commit, makeRepo, write } from "./temp-repo.js"

type Files = Record<string, string>

async function analyzeChange(files: Files, change: Files, config?: object) {
  const { repo, db, base } = makeRepo(files)
  const configPath = path.join(repo, ".git", "barringer.config.json")
  if (config) writeFileSync(configPath, JSON.stringify(config))
  write(repo, change)
  const head = commit(repo, "change")
  await buildGraph(repo, { dbDir: db })
  return analyzeBlastRadius(repo, {
    dbDir: db,
    baseRef: base,
    headRef: head,
    ...(config ? { configPath } : {}),
  })
}

const NUXT = `export default defineNuxtConfig({})\n`
const page = (text: string) => `<template><p>${text}</p></template>\n`
const spec = (body: string, imports = "") =>
  `import { test, expect } from "@playwright/test"\n${imports}\ntest("t", async ({ page, request }) => {\n${body}\n})\n`

function navigation(code: string, helper?: string) {
  const parsed = parseE2eFile("spec.ts", code)!
  return resolveE2eNavigation(parsed, helper ? [parseE2eFile("helper.ts", helper)!] : [])
}

describe("the paths an E2E spec opens", () => {
  it.each([
    ["a literal with a query", `await page.goto("/bikes?sort=price")`, ["/bikes"]],
    ["a request", `await request.get("/bikes/1")`, ["/bikes/1"]],
    ["a composed path", "const id = await pick(); await page.goto(`/bikes/${id}`)", ["/bikes/*"]],
    ["a constant", `const HUB = "/makes/a"; await page.goto(HUB)`, ["/makes/a"]],
    [
      "a table of paths",
      `for (const { route } of [{ route: "/a" }, { route: "/b" }]) await page.goto(route)`,
      ["/a", "/b"],
    ],
    ["a payload request", "await request.get(`/bikes/${id()}/_payload.json`)", ["/bikes/*"]],
  ])("reads %s", (_name, body, routes) => {
    expect(navigation(spec(body))).toMatchObject({ routes, unresolved: false })
  })

  it("follows a helper that opens the path it is given", () => {
    const helper = `import type { Page } from "@playwright/test"
      export async function visit(page: Page, url: string) { await page.goto("/"); await page.goto(url) }`
    const nav = navigation(
      spec(`await visit(page, "/account")`, `import { visit } from "./helper"`),
      helper,
    )
    expect(nav).toMatchObject({ routes: ["/", "/account"], unresolved: false })
  })

  it.each([
    ["a path from the environment", `await page.goto(process.env.TARGET!)`],
    ["a path read from the page", `await page.goto(await page.locator("a").getAttribute("href"))`],
    [
      "a followed link",
      `await page.goto("/"); await page.getByRole("link", { name: "x" }).click()`,
    ],
  ])("reports %s as unresolved", (_name, body) => {
    expect(navigation(spec(body)).unresolved).toBe(true)
  })

  it("matches paths against route patterns", () => {
    expect(visitedRouteMatches("/bikes/*", "/bikes/:slug")).toBe(true)
    expect(visitedRouteMatches("/makes/a/b", "/makes/:make/:model")).toBe(true)
    expect(visitedRouteMatches("/makes/a", "/makes/:make/:model")).toBe(false)
    expect(visitedRouteMatches("/docs/a/b", "/docs/:path*")).toBe(true)
    expect(visitedRouteMatches("/bikes", "/dealers")).toBe(false)
  })
})

describe("E2E selection for a single changed page", () => {
  const files: Files = {
    "apps/web/nuxt.config.ts": NUXT,
    "apps/web/app/app.vue": `<template><NuxtPage /></template>\n`,
    "apps/web/app/pages/bikes/[slug].vue": page("bike"),
    "apps/web/app/pages/dealers.vue": page("dealers"),
    "apps/web/tests/e2e/bike.spec.ts": spec("const id = 1 + 1; await request.get(`/bikes/${id}`)"),
    "apps/web/tests/e2e/dealers.spec.ts": spec(`await page.goto("/dealers")`),
    "apps/web/tests/e2e/unknown.spec.ts": spec(`await page.goto(process.env.TARGET!)`),
  }
  const tiers = (res: Awaited<ReturnType<typeof analyzeChange>>) =>
    Object.fromEntries(res.e2e.map((e) => [path.basename(e.specPath, ".spec.ts"), e.tier]))

  it("runs the specs that open it and the ones whose path is unknown", async () => {
    const res = await analyzeChange(files, {
      "apps/web/app/pages/bikes/[slug].vue": `<script setup lang="ts">\nconst a = 1\n</script>\n${page("bike {{ a }}")}`,
    })
    expect(tiers(res)).toMatchObject({
      bike: "must-run",
      unknown: "must-run",
      dealers: "low-priority",
    })
  })

  it("runs every spec for an app shell change, and tests by the graph, when so configured", async () => {
    const shell = {
      ...files,
      "apps/web/app/thing.spec.ts": `it("t", () => {})\n`,
      "apps/web/app/app.spec.ts": `import App from "./app.vue"\nit("t", () => { console.log(App) })\n`,
    }
    const change = { "apps/web/app/app.vue": `<template><main><NuxtPage /></main></template>\n` }

    const all = await analyzeChange(shell, change)
    expect(all.failOpen.scope).toBe("scoped")
    expect(all.impacted.componentTests).toContain("apps/web/app/thing.spec.ts")

    const graph = await analyzeChange(shell, change, { appShellFailOpen: "e2e" })
    expect(graph.failOpen).toMatchObject({ scope: "none", e2eEscalatedWorkspaces: ["apps/web"] })
    expect(graph.impacted.componentTests).toEqual(["apps/web/app/app.spec.ts"])
    expect(new Set(Object.values(tiers(graph)))).toEqual(new Set(["must-run"]))
  })

  it("keeps an explicit scopedFailOpenPatterns list as written", async () => {
    const { repo } = makeRepo({})
    const file = path.join(repo, "c.json")
    const layouts = "^apps/web/app/layouts/"
    writeFileSync(
      file,
      JSON.stringify({ appShellFailOpen: "e2e", scopedFailOpenPatterns: [layouts] }),
    )
    const config = await loadConfig(repo, file)
    expect(config.scopedFailOpenPatterns.map(String)).toEqual([String(new RegExp(layouts))])
  })
})

describe("data files with known readers", () => {
  const reads = (file: string) =>
    `import { readFileSync } from "node:fs"\nit("t", () => { readFileSync(new URL("${file}", import.meta.url), "utf8") })\n`
  const files: Files = {
    "packages/ui/data/rows.json": "[]",
    "packages/ui/test/rows.test.ts": reads("../data/rows.json"),
    "packages/ui/test/other.test.ts": `it("t", () => {})\n`,
  }
  const change = { "packages/ui/data/rows.json": "[1]" }

  it("selects the readers only", async () => {
    const res = await analyzeChange(files, change)
    expect(res.failOpen.scope).toBe("none")
    expect(res.impacted.unitTests).toEqual(["packages/ui/test/rows.test.ts"])
  })

  it("follows a JSON import to the tests of the importing module", async () => {
    const res = await analyzeChange(
      {
        "packages/ui/data/rows.json": "[]",
        "packages/ui/src/rows.ts": `import rows from "../data/rows.json"\nexport const count = rows.length\n`,
        "packages/ui/test/count.test.ts": `import { count } from "../src/rows"\nit("t", () => { count })\n`,
        "packages/ui/test/other.test.ts": `it("t", () => {})\n`,
      },
      change,
    )
    expect(res.failOpen.scope).toBe("none")
    expect(res.impacted.unitTests).toEqual(["packages/ui/test/count.test.ts"])
  })

  it.each<[string, Files]>([
    ["nothing reads it", { "packages/ui/test/rows.test.ts": `it("t", () => {})\n` }],
    [
      "another file names it without a read that is understood",
      { "packages/ui/src/load.ts": `export const load = (f = "rows.json") => fetch(f)\n` },
    ],
    [
      "a build script reads it",
      {
        "packages/ui/package.json": JSON.stringify({
          name: "@x/ui",
          scripts: { build: "npm run gen", gen: "node scripts/gen.ts" },
        }),
        "packages/ui/scripts/gen.ts": `const FILE = "data/rows.json"\nconsole.log(FILE)\n`,
      },
    ],
  ])("stays fail-open when %s", async (_name, extra) => {
    const res = await analyzeChange({ ...files, ...extra }, change)
    expect(res.failOpen.reasons).toContainEqual(
      expect.objectContaining({ rule: "unmapped_workspace_file", workspace: "packages/ui" }),
    )
    expect(res.impacted.unitTests).toContain("packages/ui/test/other.test.ts")
  })

  it("selects the test that owns a changed snapshot", async () => {
    const res = await analyzeChange(
      { ...files, "packages/ui/test/__snapshots__/rows.test.ts.snap": "a" },
      { "packages/ui/test/__snapshots__/rows.test.ts.snap": "b" },
    )
    expect(res.failOpen.scope).toBe("none")
    expect(res.impacted.unitTests).toEqual(["packages/ui/test/rows.test.ts"])
  })
})

describe("paths a runner config gives its commands", () => {
  const files: Files = {
    "apps/web/vitest.config.ts": `import { readFileSync } from "node:fs"
import { join } from "node:path"
import { fileURLToPath } from "node:url"
const ROOT = fileURLToPath(new URL("../../", import.meta.url))
export default { test: { browser: { commands: { read: (_c, p) => readFileSync(join(ROOT, p), "utf8") } } } }\n`,
    "apps/web/app/list.ts": `export const FILES = ["packages/ui/src/card.ts"]\n`,
    "apps/web/app/list.spec.ts": `import { commands } from "vitest/browser"\nimport { FILES } from "./list"\nit("t", () => { for (const f of FILES) commands.read(f) })\n`,
    "packages/ui/src/card.ts": `export const card = 1\n`,
    "packages/ui/src/other.ts": `export const other = 1\n`,
    "apps/api/package.json": JSON.stringify({ name: "@x/api" }),
    "apps/api/src/main.ts": `export const main = 1\n`,
  }

  it("runs the spec for a path it names, not for every file beside its workspace", async () => {
    const named = await analyzeChange(files, {
      "packages/ui/src/card.ts": `export const card = 2\n`,
    })
    expect(named.impacted.componentTests).toEqual(["apps/web/app/list.spec.ts"])
    const unrelated = await analyzeChange(files, {
      "apps/api/src/main.ts": `export const main = 2\n`,
    })
    expect(unrelated.impacted.componentTests).toEqual([])
  })

  it("runs the spec for any change when it names no path", async () => {
    const res = await analyzeChange(
      { ...files, "apps/web/app/list.ts": `export const FILES = [String(process.env.F)]\n` },
      { "apps/api/src/main.ts": `export const main = 2\n` },
    )
    expect(res.impacted.componentTests).toEqual(["apps/web/app/list.spec.ts"])
  })
})
