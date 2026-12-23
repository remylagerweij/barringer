# barringer

## 1.2.0

### Minor Changes

- 6d2bd9a: Select E2E specs by the routes they really open, and stop failing open for data files with known readers.
  
  False negatives closed:
  
  - E2E specs that navigate with a variable, a template, `request.*`, `fetch`, `waitForURL` or an imported helper are matched to the pages they open. Before, only `page.goto("literal")` counted, so a change to a single page could leave its own spec at low priority.
  - A spec whose path is only known at run time, or that opens a path no known page serves, runs whenever its app's code is affected.
  - An impacted layout, plugin, `app.vue`, global or named middleware reaches the pages it wraps, and a nested page is affected by its parent page.
  - A page reached through several changed API routes counts as live unless the spec mocks all of them.
  - A graph built with another config is resynced before analysis. Before, files the first config classified as config had no symbols, so their tests were not selected.
  - A test runner that reads another workspace through a browser command also depends on that workspace's dependencies.
  
  Precision:
  
  - A changed data file (`.json`, `.sql`, …) or snapshot selects its readers when every mention of it is understood; otherwise its workspace still fails open.
  - `new URL(path, import.meta.url)` resolves from the file itself only. Before, `"../"` could match every workspace and select a spec on unrelated changes.
  - A spec that opens repo files through a browser command runs for the paths it and its imports name, or for every change when it names none.
  
  New option `appShellFailOpen: "e2e"`: a changed `app.vue`, `plugins/**` or `layouts/**` runs every E2E spec, while unit and component tests follow the graph. The default is unchanged.
  
  The README now documents that `scopedFailOpenPatterns` replaces the built-in list and what `scopedWorkspaceRules` with `workspaces: []` does. New benchmarks: `bench:mutation` and `bench:shadow-replay`.
  
  The result has a new field, `failOpen.e2eEscalatedWorkspaces`. Stored graphs are rebuilt once on first use.

## 1.1.0

### Minor Changes

- 11913e6: Close false negatives found by replaying real CI failures: 110 commits of a production Nuxt monorepo (76/76 first failures selected; +2.7% unit, +1.7% component and +4.7% E2E executions over 1.0.1) and seven public repositories (nuxt/nuxt, nuxt/ui, vueuse, TanStack/query, slidev, vuejs/core, nuxt/devtools), where every remaining miss is a recurring flake or unrelated to its diff:
  
  - Select tests and sources that read a changed path without importing it: `import.meta.glob` patterns, `new URL(..., import.meta.url)`, literal fs/path arguments, and repo-path literals in test files. A doc-ignored file (`.md`, `.svg`, `.png`) read this way is no longer skipped.
  - Treat paths read by a Vitest or Vite config, and by the local modules it imports, as inputs of the specs in that workspace that use its browser `commands`.
  - Map Vitest `__screenshots__/<spec>/` and Playwright `<spec>-snapshots/` baselines to their spec.
  - `analyze --base --head` syncs a graph cached at another commit before analysing, and fails open globally when `--head` is not the checked-out commit. Previously a PR was analysed against the cached `main` graph.
  - `sync --git-hint` diffs from the commit the graph was last synced at, so a cache restored from an older commit picks up every modified file.
  - `analyze --base X --head Y` diffs from `merge-base(X, Y)`.
  - The graph schema version is recorded; a graph built by an older version is reparsed in full on first use.
  - New `bench:failure-replay` benchmark; `bench:replay` now analyses each commit against a graph of its own tree.
  - A source checkout run through tsx no longer parses with a `dist` worker older than `src`; it parses in-process instead.
  - Specs under a Playwright config's literal `testDir` (top level or per project) are E2E specs wherever they live, not only under `tests/e2e`. Workspaces nested inside a `testDir`, such as fixture apps or `testDir: "./apps"`, keep their own Vitest files.
  - A graph written by an older graph schema, such as a CI cache restored from 1.0.1, is rebuilt in full. Before, its files were dropped but the graph still counted as built, so an analysis that skipped the sync (`skipSync`, or a graph already at the head commit) ran on an empty graph and selected nothing.
  - `*.test.tsx`, `*.spec.tsx` and their `.jsx` forms are tests. Before, they were classified as source and never selected.
  - Workspace globs: only the `packages:` list of `pnpm-workspace.yaml` is read (not every YAML list in the file), and `**`, nested `*` and `!negation` globs are expanded.
  - A changed root-package file that other files import, or a root test, is analysed through the graph instead of failing open globally. A root script nothing imports still fails open.
  - A workspace package whose `import`/`default` export points at unbuilt output (`build/`, `dist/`) resolves through the first export condition that exists in the checkout, such as a custom condition pointing at `src/`.
  - A test handed its workspace or repo root (`resolve(import.meta.dirname, "..")`) depends on every file below it.
  - A test that reads a workspace directory (a fixture app it builds), and every spec under a Playwright `testDir` whose `webServer` command names a workspace, depends on that workspace and the workspaces it depends on.
  - New `bench:collect-ci-failures` script collects failing test files from a public repo's GitHub Actions logs for `bench:failure-replay`.
  - A Playwright `testDir` computed from literals (`path.join(__dirname, "e2e")`, `fileURLToPath(new URL("./e2e", import.meta.url))`, a template string or a top-level `const`) is read like a literal one, and files matching a custom `testMatch` (`**/*.e2e.ts`, `/.*\.pw\.ts$/`) under it are E2E specs.

## 1.0.1

### Patch Changes

- Commit `README.md` and `LICENSE` directly in `packages/barringer/` so `npmjs.com` renders package documentation and metadata properly.
- Normalize `bin.barringer` to `"dist/cli.js"` and remove `postpack` cleanup so npm 11 packaging emits zero warnings.

## 1.0.0

### Major Changes

- Initial public release of Barringer: continuous SQLite + binary CSR dependency graph, symbol-level tri-channel AST hashing (`valueHash`, `typeHash`, `styleHash`), transitive `vi.mock()` forward verification, hybrid pure-TS GBDT Playwright E2E scorer with Saabas attribution, V8/Istanbul dynamic coverage overlay, and two-tier fail-open escalation.
