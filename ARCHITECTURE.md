# Barringer Architecture & Phase 1 Design Record

## 1. Executive Summary

`barringer` is a locally installable Node.js/TypeScript engine that computes the exact **blast radius** of a `git diff` across large Node.js + Vue.js / Nuxt 4 monorepos (including Vitest unit/component suites, Nitro server APIs, Nuxt pages/routes, and Playwright E2E specs).

The design enforces three strict architectural boundaries:

1. **Deterministic Core vs. Probabilistic E2E Layer**: Static symbol-level dependencies drive unit/component/typecheck selection with **100% deterministic recall**; a pure-TypeScript Gradient Boosted Decision Tree (GBDT) model **only** scores and prioritizes grey-zone Playwright E2E specs and never overrides or drops deterministic edges.
2. **Continuous Persistent Graph**: Instead of rebuilding an AST graph from scratch on every CI run, `barringer` persists file, symbol, AST-hash, edge, route, and co-failure state in **SQLite (`node:sqlite`, WAL mode)** for ACID incremental updates, paired with a compact **binary Compressed Sparse Row (`CSR`) reverse-adjacency cache** (`graph.csr.bin`) for sub-millisecond reverse BFS.
3. **Two-Tier Fail-Open Escalation**: Unmapped global configuration changes escalate the whole monorepo; app/package-scoped configuration, Nuxt global middleware/layouts, parse failures, and dynamic `import(expr)` escalate only the affected workspace and its reverse workspace dependents.

---

## 2. Empirical Phase 1 Micro-Benchmark Results

Measured directly on this host (`macOS arm64`, Node `v26.13.0`, `benchmarks/phase1-parser-bench.ts`):

### 2.1 AST Parsing & Vue SFC Extraction (`N = 1,000` files, `960 KB` TS)

| Parser / Pipeline                    | Elapsed (ms) | Throughput (files/sec) | Bandwidth (MB/s) | Speedup vs `tsc` | Notes                                                                            |
| ------------------------------------ | -----------: | ---------------------: | ---------------: | ---------------: | -------------------------------------------------------------------------------- |
| `oxc-parser` (`rawTransfer: true`)   | **11.79 ms** |             **84,798** |   **79.50 MB/s** |        **5.71x** | Rust N-API + zero-copy raw transfer + native ESM `staticImports`/`staticExports` |
| `oxc-parser` (JSON transfer)         |     68.75 ms |                 14,545 |       13.64 MB/s |            0.98x | N-API JSON serialization overhead                                                |
| `typescript` (`ts.createSourceFile`) |     67.28 ms |                 14,863 |       13.93 MB/s |            1.00x | AST only; requires separate pass for ESM import/export metadata                  |
| `@vue/compiler-sfc` + `oxc-parser`   |     60.87 ms |                 16,430 |                — |                — | Full SFC splitting (`<script setup>`, `<template>`, `<style>`) + TS AST          |

### 2.2 Module Resolution (`oxc-resolver` `ResolverFactory`)

- **10,000** resolutions (`tsconfig` `@/*` path aliases + cross-package relative paths): **7.45 ms** (**1,341,517 lookups/sec**, **0.75 us/lookup**).
- Native Rust `enhanced-resolve` semantics (`tsconfig` `references: "auto"`, `package.json#exports`, workspace symlinks) with zero TypeScript compiler host overhead.

### 2.3 Persistent Storage & Reverse Traversal (`5,000` nodes, `30,000` edges)

| Operation                                       | Measured Latency | Notes                                                          |
| ----------------------------------------------- | ---------------: | -------------------------------------------------------------- |
| SQLite cold seed (`5k` files, `30k` edges, WAL) |         26.68 ms | Single transaction via built-in `node:sqlite` (`DatabaseSync`) |
| SQLite incremental upsert (1 file)              |     **0.542 ms** | ACID transactional symbol + edge replacement                   |
| SQLite incremental upsert (10 files)            |     **5.171 ms** | —                                                              |
| SQLite incremental upsert (50 files)            |    **25.836 ms** | —                                                              |
| CSR binary build (`graph.csr.bin`, `166 KB`)    |         16.35 ms | Rebuilt lazily only when `csr_generation !== db_generation`    |
| CSR binary load from disk                       |     **0.088 ms** | Direct `Uint32Array` / `Uint8Array` views over `Buffer`        |
| **CSR reverse BFS (avg over 100 queries)**      |    **0.0735 ms** | **144x faster** than SQLite `WITH RECURSIVE` CTE (`10.619 ms`) |

### 2.4 Why Pure Node.js + Prebuilt Native Bindings (`oxc`) Wins

- **Zero cold-start IPC penalty**: Unlike spawning a Python sidecar (`~150-300 ms` per CI invocation) or building a custom Rust binary (requires `rustc`/`cargo` on every developer machine), `oxc-parser` (`rawTransfer: true`), `oxc-resolver`, `@vue/compiler-sfc`, and Node 26's built-in `node:sqlite` all run in-process with zero compilation step.
- **Sub-10ms warm path**: On a 1-file diff, `git diff` + `oxc-parser` + SQLite upsert + CSR reverse BFS comfortably completes in a few milliseconds.

---

## 3. Continuous Hybrid Graph Storage Model

### 3.1 SQLite (`graph.db`, WAL Mode) — Incremental Source of Truth

Stored in `.barringer/graph.db` (configurable via `--db` so read-only targets remain untouched).

```sql
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA foreign_keys = ON;
```

Core tables:

- `meta(key TEXT PRIMARY KEY, value TEXT)`: stores `schema_version`, `db_generation`, `csr_generation`, `root_path`.
- `workspaces(name TEXT PRIMARY KEY, package_name TEXT, root_dir TEXT, kind TEXT, nuxt_extends_json TEXT)`: monorepo apps and packages plus Nuxt `extends` layer chain.
- `files(id INTEGER PRIMARY KEY, path TEXT UNIQUE, workspace TEXT, content_hash TEXT, mtime_ms REAL, kind TEXT, parse_status TEXT, has_dynamic_import INTEGER)`: `kind` in `source | vue | css | test_unit | test_component | test_e2e | config | other`.
- `symbols(id INTEGER PRIMARY KEY, file_id INTEGER, name TEXT, kind TEXT, value_hash TEXT, type_hash TEXT, style_hash TEXT, is_exported INTEGER)`: every top-level declaration, default export, `<template>`/`<style>` section, and synthetic `__module_init__` (top-level side effects) gets a row.
- `edges(src_symbol_id INTEGER, dst_symbol_id INTEGER, edge_kind INTEGER)`: directed dependency (`src` uses `dst`). Indexed by `dst_symbol_id` and `src_symbol_id`.
- `intra_edges(src_symbol_id INTEGER, dst_symbol_id INTEGER)`: within-file dependency (`exportedFn -> privateHelper`) so modifying a private helper dirties ONLY the exported symbols that transitively reference it.
- `test_mocks(test_file_id INTEGER, mocked_file_id INTEGER, is_partial INTEGER)`: tracks `vi.mock()` / `jest.mock()` boundaries (`is_partial = 1` when `importOriginal`/`importActual` is detected).
- `routes(id INTEGER PRIMARY KEY, route_pattern TEXT, kind TEXT, file_id INTEGER, http_method TEXT)`: Nuxt `app/pages/**/*.vue` routes and Nitro `server/api/**/*` routes.
- `e2e_specs(file_id INTEGER PRIMARY KEY, visited_routes_json TEXT, live_api_routes_json TEXT, mocked_api_routes_json TEXT, tags_json TEXT)`: Playwright spec metadata.
- `co_failures(changed_path TEXT, e2e_spec_path TEXT, fail_count INTEGER, total_runs INTEGER, last_seen_ts INTEGER)`: historical co-failure counts for GBDT training/inference.

### 3.2 Binary CSR Cache (`graph.csr.bin`) — Hot-Path Reverse Adjacency

When `csr_generation === db_generation`, queries never run SQL graph joins. They load `graph.csr.bin`:

```
[Header: 24 bytes]
  magic: "BRCSR001" (8B)
  generation: uint32 (4B)
  symbolCount: uint32 (4B)
  edgeCount: uint32 (4B)
  fileCount: uint32 (4B)
[Body: typed-array aligned]
  revOffsets:   Uint32Array(symbolCount + 2)   // incoming edges start/end per dst symbol
  revTargets:   Uint32Array(edgeCount)         // src symbol IDs
  revEdgeKinds: Uint8Array(edgeCount)          // EdgeKind enum
  symbolToFile: Uint32Array(symbolCount + 1)   // O(1) symbol -> file mapping
```

During reverse BFS on `revOffsets`/`revTargets`, we record `parentSymbol[node]` and `parentEdgeKind[node]`, making `explain` provenance path reconstruction `O(pathLength)` with zero extra queries.

---

## 4. Symbol-Level Precision & False-Positive Elimination

### 4.1 Canonical Tri-Channel AST Hashing (`valueHash`, `typeHash`, `styleHash`)

Raw text hashes (`sha256(file)`) trigger massive false positives on comments, Prettier formatting, or TypeScript-only refactors. `barringer` computes three independent canonical SHA-256 hashes (truncated to 64-bit hex) per symbol:

1. **`valueHash`**: Recursive AST serializer that ignores source locations (`start`/`end`), comments, quote styles, semicolons, and **strips all TypeScript-only nodes/properties**:
   - `typeAnnotation`, `returnType`, `typeParameters`, `implements`, `declare`
   - `TSAsExpression`, `TSSatisfiesExpression`, `TSNonNullExpression`, `TSTypeAssertion` (unwrapped to their inner `.expression`)
   - For `.vue` SFCs, `<script setup>` + `<script>` runtime bindings and `<template>` AST (excluding HTML comments) contribute to the component's `valueHash`.
2. **`typeHash`**: Canonical AST hash of `TSInterfaceDeclaration`, `TSTypeAliasDeclaration`, `TSDeclareFunction`, and the type signatures of exported symbols.
3. **`styleHash`**: Canonical hash of `.css` files and `.vue` `<style>` blocks after stripping CSS `/* ... */` comments and normalizing whitespace.

### 4.2 Edge Semantics & Routing Matrix

| Edge Kind            | Code | Produced From                                                           | Traversed By `value` Seed | Traversed By `type` Seed | Traversed By `style` Seed |
| -------------------- | :--: | ----------------------------------------------------------------------- | :-----------------------: | :----------------------: | :-----------------------: |
| `value`              |  1   | Runtime `import { x }`, `import x`, `require`, intra-file call          |            Yes            |      Typecheck only      |            No             |
| `type`               |  2   | `import type { T }`, `import { type T }`, `export type`                 |      Typecheck only       |      Typecheck only      |            No             |
| `style`              |  3   | `<style>` change, CSS `@import`, theme CSS import                       |            No             |            No            |      Component + E2E      |
| `side_effect`        |  4   | `import './side-effect'`, top-level `__module_init__`                   |            Yes            |            No            |            No             |
| `template_component` |  5   | `<MyComp />` / `<my-comp />` in Vue `<template>`                        |            Yes            |            No            |      Component + E2E      |
| `nuxt_auto_import`   |  6   | Nuxt client auto-imports & Nitro `server/utils/*` auto-imports          |            Yes            |      Typecheck only      |      Component + E2E      |
| `api_route`          |  7   | `$fetch('/api/...')` / `useFetch('/api/...')` -> Nitro `server/api/`    |            Yes            |            No            |            No             |
| `reexport`           |  8   | Barrel `export { a as b } from`, `export * from`, `export * as ns from` |            Yes            |      Typecheck only      |            No             |
| `provide_inject`     |  9   | Vue `provide("key", ...)` <-> `inject("key")` across layers             |            Yes            |            No            |            No             |
| `prisma_model`       |  10  | `schema.prisma` `model`/`enum` <-> `(prisma\|db\|tx).<model>.<op>()`    |            Yes            |      Typecheck only      |            No             |
| `dynamic_coverage`   |  11  | Optional V8/Istanbul per-test coverage overlay (`dynamic_edges` table)  |    Yes (value changes)    |            No            |            No             |

**Consequence of Typed Edges**:

- Editing an exported `interface` or adding a JSDoc/type annotation changes `typeHash` only -> reports affected **typecheck** targets/files, **0** unit/component/E2E tests.
- Editing `<style scoped>` or `packages/theme/colour.css` changes `styleHash` only -> triggers **component** tests and **E2E** candidates, **0** pure unit tests.
- Editing a comment, formatting, or an unreferenced dead helper leaves `valueHash`, `typeHash`, and `styleHash` of every exported symbol identical -> **0** targets triggered.

### 4.3 Barrel Files (`index.ts`) & Private Helpers

- Barrel files do **not** collapse into a single file-level node. Each re-exported symbol (`export { foo } from './a'` or `export * from './b'`) creates a symbol-level `reexport` edge directly to the originating symbol `(fileB, foo)`. Editing `(fileB, bar)` never activates consumers of `(fileA, foo)`.
- Intra-file private helpers (`function internalHelper()`) link only to the exported symbols in the same file whose AST references `internalHelper`. Consumers of sibling exports in the same file remain untouched.

### 4.4 Nuxt 4 Layers & Auto-Import Resolution

For every workspace with `nuxt.config.ts`, `barringer` parses `extends: [...]` (e.g. `["../../packages/ui"]`) and indexes Nuxt auto-import directories (`app/components`, `components`, `app/composables`, `composables`, `app/utils`, `utils`, `app/stores`, `stores`, plus `app/pages` and `server/api`).

- In `<template>`, PascalCase and kebab-case tags (`<UiPriceTag>` / `<ui-price-tag>`) are matched against explicit imports first, then the app's Nuxt auto-import registry.
- In `<script setup>`, free identifiers (e.g. `usePricing`, `useCartStore`) that are not locally declared or explicitly imported are matched against the Nuxt composable/util/store auto-import registry.

### 4.5 Transitive Mock Boundary Verification

Standard reverse BFS stops too early or triggers falsely when a test mocks an intermediate module:

- During extraction, `vi.mock(spec, factory?)` / `jest.mock(spec, factory?)` records `test_mocks(test_file_id, mocked_file_id, is_partial)`.
- If `factory` invokes `importOriginal` or `importActual`, `is_partial = 1` (mock does NOT sever the edge). `vi.spyOn` is never treated as blocking.
- Whenever reverse BFS reaches a test file `T` that has full mocks `M(T)`:
  - We run a fast **forward reachability check** from `T`'s file symbols toward the dirty seed symbols while **blocking traversal into any file in `M(T)`**.
  - If `T` can still reach a dirty symbol via an unmocked branch (e.g. a diamond where branch B is unmocked), `T` **is triggered**.
  - If every path from `T` to all dirty symbols passes through `M(T)` (both direct `vi.mock('./leaf')` and transitive `vi.mock('./mid')` when `./leaf` changes), `T` is **pruned** (verified True Negative).

---

## 5. Hybrid Decision Layer (Pure-TS GBDT for E2E & Grey Zone)

Playwright E2E tests often exercise pages, SSR middleware, API routes, and shared state without static ES module import chains (e.g., `page.goto('/checkout')` hitting `/api/checkout` or mocking `/api/dealers` via `page.route()`).

### 5.1 Hard Invariant

> The GBDT decision layer **never** adds, removes, or overrides deterministic unit, component, or typecheck results. It **only** scores and ranks Playwright E2E specs (`probability in [0, 1]`, tiered into `must-run`, `high-priority`, `low-priority`) and grey-zone routes.

### 5.2 Feature Vector (12 Features per `(diff, e2e_spec)` Pair)

1. `directRouteMatch` (`0|1`): `e2e_spec` calls `goto()` on a route whose page component or transitive dependency is in the deterministic blast radius.
2. `apiRouteLiveMatch` (`0|1`): `e2e_spec` interacts with an API route (without `route.fulfill` mocking it) whose `server/api/*` handler or dependency changed.
3. `apiRouteMockedOnly` (`0|1`): changed API route is explicitly stubbed with `page.route(..., r => r.fulfill(...))` in this spec (strong negative signal against needing to run the spec for a server-only handler change).
4. `minGraphDistance` (`[0..1]`): `1 / (1 + minHops)` from changed symbols to any page/API used by the E2E spec (`0` if unreachable).
5. `impactedPublicSymbolCount` (normalized): number of impacted exported runtime symbols in the spec's app/dependencies.
6. `impactedStoreCount`: number of impacted Pinia stores in the spec's app.
7. `impactedSharedLayoutOrMiddleware` (`0|1`): whether a shared layout or route middleware in the spec's app changed.
8. `impactedComponentCount`: number of impacted Vue components in the spec's app.
9. `styleOnlyChange` (`0|1`): whether the diff is exclusively CSS/style changes.
10. `tagDomainOverlap` (`[0..1]`): token overlap between changed file paths/symbols and spec filename / `@tag` annotations.
11. `sameApp` (`0|1`): whether the changed files belong to (or are depended on by) the E2E spec's host app.
12. `historicalCoFailureRate` (`[0..1]`): Laplace-smoothed co-failure probability `(fail_count + 0.5) / (total_runs + 2.0)` from `co_failures`.

### 5.3 Model & Interpretability

- Binary logistic Gradient Boosted Decision Trees (`nEstimators = 32`, `maxDepth = 3`, `learningRate = 0.15`, L2 leaf regularization `lambda = 1.0`), serialized as JSON (`model.json`).
- Inference computes exact per-tree root-to-leaf value deltas (`Saabas` attribution), allowing `barringer explain <e2e-spec>` to emit the exact positive/negative contribution of each feature alongside deterministic route/graph links.

---

## 6. Two-Tier Fail-Open Escalation

When changes fall outside the static dependency graph, `barringer` fails open instead of risking silent false negatives:

- **Tier 1 — Global Fail-Open** (escalates all workspaces, unit, component, typecheck, and E2E suites):
  - Root `package.json`, lockfiles (`package-lock.json`, `pnpm-lock.yaml`, `yarn.lock`), `turbo.json`, `pnpm-workspace.yaml`
  - Root `tsconfig*.json` or `packages/tsconfig/**`
  - `.env*`, `.github/workflows/**`, root `playwright.config*`
  - Unmapped files in repo root (excluding pure docs `*.md`, `docs/**`)
- **Tier 2 — Package/App-Scoped Fail-Open** (escalates the owning workspace + its reverse workspace dependents, isolating unrelated apps):
  - Workspace `nuxt.config.*`, `vite.config.*`, `vitest*.config.*`, `playwright*.config.*`, `package.json`
  - Database migrations (`prisma/migrations/**`, `supabase/**`) and `datasource`/`generator` edits inside `schema.prisma` (model/enum edits stay scoped at model granularity!)
  - Nuxt global middleware (`app/middleware/*.global.*`), Nuxt plugins (`app/plugins/**`), root `app/app.vue`, root `app/layouts/**`
  - Any changed source file with a syntax/parse error (`parse_status === 'error'`) or non-static dynamic `import(expr)` (`has_dynamic_import === 1`)

All patterns (including `extraDocIgnorePatterns`, `extraScopedFailOpenPatterns`, and `scopedWorkspaceRules`) are configurable via `barringer.config.json` (or `--config <path>` for read-only runs).

### 6.1 Content Reads

A test can depend on a file it never imports: a glob of icons, a fixture read from disk, a prompt a server util loads, a baseline screenshot. An import graph cannot see these edges, and a doc-ignore pattern (`*.md`, `*.svg`, `*.png`) would otherwise drop the change before any rule sees it. Every parsed file therefore records the path literals it reads at runtime:

- `import.meta.glob` patterns (negations included as positives: over-selecting is safe), `new URL(lit, import.meta.url)`, and literal arguments of `fs` and `path.join`/`resolve` calls.
- In test files, any literal that looks like a repo path (`./`, `../`, `apps/`, `packages/`, `src/`, …).

Each literal is resolved against the file's directory, its workspace root and the repo root, because a runtime path resolves against whatever cwd the runner uses; a literal that resolves to the repo root itself is dropped as uninformative. A changed path matching a test's reference selects that test; one matching a source's reference seeds every symbol of that source, so its own dependents follow through the graph. Content matching runs before doc-ignore.

Vitest and Vite configs and the local modules they import run inside the test process, and a path they read reaches a spec through a custom browser command. Such a path is therefore an input of every spec in that workspace that imports `commands` from `vitest/browser`; the selection stays inside the workspace and does not escalate reverse dependents. Playwright configs are left to the E2E layer: their reads (`.env` files, setup scripts) feed every spec alike and say nothing about which one a change affects. A plugin that serves a directory to specs that do not use commands is not tracked; a spec that depends on it should name the path, for example in an `import.meta.glob`. Vitest `__screenshots__/<spec>/` and Playwright `<spec>-snapshots/` baselines map to their spec.

### 6.2 Graph Freshness

The graph describes exactly one tree, and analysis is only sound against that tree. The store records the commit it was last synced at (`graph_head_sha`) and the schema version that extracted its facts; an older schema is reparsed in full.

- `analyze` with a graph synced at another commit runs a full mtime sync of the checked-out tree first, with full topology discovery.
- `analyze --head <ref>` where `<ref>` is not the checked-out commit cannot be analysed against a matching graph and fails open globally (`head_not_checked_out`).
- `analyze --base X --head Y` diffs from `merge-base(X, Y)`, so commits that landed on `X` after the fork are not counted as the change.
- `sync --git-hint` hints every path changed since `graph_head_sha`, not just the working tree, so a cache restored from an older commit is fully refreshed.

---

## 7. Parallel Cold-Build, Dynamic Coverage Overlay & CI Telemetry

1. **Parallel Cold-Build (`worker_threads`)**: When a cold build or large sync parses `>= 250` files, `parseFilesParallel` distributes parsing across `min(availableParallelism - 1, 6)` worker threads (`src/parser/parse-worker.ts`), reducing cold build time on a 6,240-file production Nuxt 4 monorepo from `14.35 s` to `8.44 s` while keeping single-file warm syncs free of worker startup overhead.
2. **Dynamic V8/Istanbul Coverage Overlay (`dynamic_edges`)**: `ingest-coverage` imports per-test runtime coverage maps into SQLite. On runtime (`value`/`lifecycle`) symbol changes, impacted test sets are unioned with `dynamic_edges` (never firing on comments, formatting, or type-only diffs).
3. **Durable CI Telemetry (`record-ci`, `export-history`, `import-history`)**: Because `actions/cache` is evictable and branch-isolated on PRs, CI workflows store `graph.db` + `graph.csr.bin` in `actions/cache` (written on `main`, restored read-only on PRs) and stream `co_failures` records as JSONL to durable object storage for scheduled `barringer train` updates.
