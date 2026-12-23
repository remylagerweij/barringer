import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import type { BlastRadiusConfig } from "./types.js"

/** App-wide Nuxt runtime files; `appShellFailOpen` decides what a change to one selects. */
const APP_SHELL_PATTERNS = [
  /^(?:apps|packages)\/[^/]+\/(?:app\/)?plugins\//,
  /^(?:apps|packages)\/[^/]+\/(?:app\/)?app\.vue$/,
  /^(?:apps|packages)\/[^/]+\/(?:app\/)?layouts\//,
]

export function isAppShellFile(relPath: string): boolean {
  return APP_SHELL_PATTERNS.some((re) => re.test(relPath))
}

/** Identifies the settings that decide how files are classified, and so what the graph holds. */
export function classificationKey(config: BlastRadiusConfig): string {
  return JSON.stringify([
    [
      config.globalFailOpenPatterns,
      config.scopedFailOpenPatterns,
      config.docIgnorePatterns,
      config.testUnitPatterns,
      config.testComponentPatterns,
      config.testE2ePatterns,
    ].map((list) => list.map(String)),
    config.ignoreDirNames,
  ])
}

export const DEFAULT_CONFIG: BlastRadiusConfig = {
  globalFailOpenPatterns: [
    /^package\.json$/,
    /^package-lock\.json$/,
    /^pnpm-lock\.yaml$/,
    /^yarn\.lock$/,
    /^bun\.lockb?$/,
    /^turbo\.json$/,
    /^pnpm-workspace\.yaml$/,
    /^tsconfig(\..+)?\.json$/,
    /^packages\/tsconfig\//,
    /^\.env(?:\.(?!example$).+)?$/,
    /^\.nvmrc$/,
    /^\.github\/workflows\//,
    /^playwright\.config(\..+)?\.(ts|js|mjs|cjs)$/,
    /^vitest\.workspace\.(ts|js|mjs|cjs)$/,
  ],
  scopedFailOpenPatterns: [
    /^(?:apps|packages)\/[^/]+\/package\.json$/,
    /^(?:apps|packages)\/[^/]+\/nuxt\.config\.(ts|js|mjs|cjs)$/,
    /^(?:apps|packages)\/[^/]+\/vite\.config\.(ts|js|mjs|cjs)$/,
    /^(?:apps|packages)\/[^/]+\/vitest(\.[^/]+)?\.config\.(ts|js|mjs|cjs)$/,
    /^(?:apps|packages)\/[^/]+\/playwright(\.[^/]+)?\.config\.(ts|js|mjs|cjs)$/,
    /^(?:apps|packages)\/[^/]+\/tsconfig(\..+)?\.json$/,
    /^(?:apps|packages)\/[^/]+\/(?:app\/)?middleware\/.*\.global\.(ts|js|mjs)$/,
    ...APP_SHELL_PATTERNS,
    /^(?:apps|packages)\/[^/]+\/(?:prisma\/migrations|supabase)\//,
  ],
  scopedWorkspaceRules: [],
  appShellFailOpen: "all",
  docIgnorePatterns: [
    /(^|\/)node_modules\//,
    /^\.barringer\//,
    /^\.blast-radius\//,
    /^\.bench-cache\//,
    /^\.nuxt\//,
    /^\.output\//,
    /^\.turbo\//,
    /^\.vercel\//,
    /(^|\/)(coverage|test-results|playwright-report)\//,
    /\.md$/i,
    /(^|\/)docs\//,
    /(^|\/)\.env\.example$/,
    /^\.gitignore$/,
    /^\.prettierignore$/,
    /^\.prettierrc/,
    /^\.eslint/,
    /^\.claudelint/,
    /^\.DS_Store$/,
    /\.tsbuildinfo$/,
    /\.png$/i,
    /\.jpg$/i,
    /\.jpeg$/i,
    /\.webp$/i,
    /\.svg$/i,
    /\.ico$/i,
  ],
  ignoreDirNames: [
    "node_modules",
    ".git",
    ".nuxt",
    ".output",
    ".turbo",
    ".vercel",
    ".barringer",
    ".blast-radius",
    ".bench-cache",
    "dist",
    "coverage",
    "test-results",
    "playwright-report",
  ],
  e2eMustRunThreshold: 0.65,
  e2eHighThreshold: 0.35,
  testUnitPatterns: [/\.test\.(ts|tsx|js|jsx|mts|mjs|cts|cjs)$/, /\/test\/unit\//],
  testComponentPatterns: [/(?<!\/e2e\/.*)\.spec\.(ts|tsx|js|jsx|mts|mjs)$/, /\/test\/component\//],
  testE2ePatterns: [/\/tests?\/e2e\/.*\.(spec|test)\.(ts|tsx|js|jsx|mts|mjs)$/],
}

export async function loadConfig(
  repoRoot: string,
  explicitConfigPath?: string,
): Promise<BlastRadiusConfig> {
  let jsonPath: string
  if (explicitConfigPath) {
    jsonPath = path.resolve(explicitConfigPath)
  } else {
    const primary = path.join(repoRoot, "barringer.config.json")
    const legacy = path.join(repoRoot, "blast-radius.config.json")
    jsonPath = existsSync(primary) ? primary : legacy
  }
  if (!existsSync(jsonPath)) {
    return DEFAULT_CONFIG
  }
  try {
    const raw = JSON.parse(readFileSync(jsonPath, "utf8")) as Record<string, unknown>
    const toRegexList = (val: unknown, fallback: RegExp[]): RegExp[] =>
      Array.isArray(val) ? val.map((s) => new RegExp(String(s))) : fallback
    const extraGlobal = toRegexList(raw.extraGlobalFailOpenPatterns, [])
    const extraScoped = toRegexList(raw.extraScopedFailOpenPatterns, [])
    const extraIgnore = toRegexList(raw.extraDocIgnorePatterns, [])
    const scopedWorkspaceRules = Array.isArray(raw.scopedWorkspaceRules)
      ? raw.scopedWorkspaceRules
          .filter(
            (r): r is { pattern: string; workspaces: string[] } =>
              Boolean(r) &&
              typeof r === "object" &&
              typeof (r as Record<string, unknown>).pattern === "string" &&
              Array.isArray((r as Record<string, unknown>).workspaces),
          )
          .map((r) => ({ pattern: new RegExp(r.pattern), workspaces: r.workspaces.map(String) }))
      : DEFAULT_CONFIG.scopedWorkspaceRules
    const appShellFailOpen = raw.appShellFailOpen === "e2e" ? "e2e" : "all"
    const scopedDefaults =
      appShellFailOpen === "e2e"
        ? DEFAULT_CONFIG.scopedFailOpenPatterns.filter((re) => !APP_SHELL_PATTERNS.includes(re))
        : DEFAULT_CONFIG.scopedFailOpenPatterns

    return {
      ...DEFAULT_CONFIG,
      globalFailOpenPatterns: [
        ...toRegexList(raw.globalFailOpenPatterns, DEFAULT_CONFIG.globalFailOpenPatterns),
        ...extraGlobal,
      ],
      scopedFailOpenPatterns: [
        ...toRegexList(raw.scopedFailOpenPatterns, scopedDefaults),
        ...extraScoped,
      ],
      scopedWorkspaceRules,
      appShellFailOpen,
      docIgnorePatterns: [
        ...toRegexList(raw.docIgnorePatterns, DEFAULT_CONFIG.docIgnorePatterns),
        ...extraIgnore,
      ],
      ignoreDirNames: Array.isArray(raw.ignoreDirNames)
        ? raw.ignoreDirNames.map(String)
        : DEFAULT_CONFIG.ignoreDirNames,
      e2eMustRunThreshold:
        typeof raw.e2eMustRunThreshold === "number"
          ? raw.e2eMustRunThreshold
          : DEFAULT_CONFIG.e2eMustRunThreshold,
      e2eHighThreshold:
        typeof raw.e2eHighThreshold === "number"
          ? raw.e2eHighThreshold
          : DEFAULT_CONFIG.e2eHighThreshold,
    }
  } catch {
    return DEFAULT_CONFIG
  }
}
