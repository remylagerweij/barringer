<div align="center">

# ☄️ Barringer

**Sub-second, symbol-level blast-radius analysis and hybrid GBDT E2E test prioritization for Node.js, Vue.js, and Nuxt monorepos.**

*Named after Daniel Moreau Barringer, who first proved Meteor Crater was an impact crater — built to map the exact impact radius of every git diff.*

[![npm version](https://img.shields.io/npm/v/barringer.svg?color=42b883&logo=npm)](https://www.npmjs.com/package/barringer)
[![npm downloads](https://img.shields.io/npm/dm/barringer.svg?color=42b883&logo=npm)](https://www.npmjs.com/package/barringer)
[![node version](https://img.shields.io/node/v/barringer.svg?color=42b883&logo=node.js)](https://nodejs.org)
[![CI](https://github.com/remylagerweij/barringer/actions/workflows/ci.yml/badge.svg)](https://github.com/remylagerweij/barringer/actions/workflows/ci.yml)
[![deterministic recall](https://img.shields.io/badge/recall-100%25-42b883)](#-verified-benchmarks--audits)
[![oracle audit](https://img.shields.io/badge/oracle-86%2F86%20passing-42b883)](#-verified-benchmarks--audits)
[![mutation recall](https://img.shields.io/badge/mutation%20recall-67%2F67%20(0%20escaped)-42b883)](#-verified-benchmarks--audits)
[![License: MIT](https://img.shields.io/badge/License-MIT-yellow.svg)](https://opensource.org/licenses/MIT)

[Quick Start](#-quick-start) • [Features](#-key-features) • [How It Works](#-how-it-works) • [Benchmarks](#-verified-benchmarks--audits) • [GitHub Actions CI](#-github-actions-ci) • [Architecture](./ARCHITECTURE.md)

</div>

---

Barringer maps your entire monorepo into a **persistent SQLite (`node:sqlite`) + binary CSR (`Uint32Array`) dependency graph** powered by `oxc-parser`, `oxc-resolver`, and `@vue/compiler-sfc`. On every `git diff`, it performs symbol-level tri-channel impact traversal (`valueHash`, `typeHash`, `styleHash`) with zero-false-negative fail-open guards and a pure-TypeScript GBDT scorer for grey-zone Playwright E2E specs.

---

## ⚡ Quick Start

### Zero-Install (Run Instantly)

Analyze your repository without installing anything:

```bash
npx barringer@latest analyze
```

### Install as a Dev Dependency

```bash
# npm
npm i -D barringer

# pnpm
pnpm add -D barringer

# yarn
yarn add -D barringer

# bun
bun add -d barringer
```

Add `.barringer/` to your repository's `.gitignore`, then add scripts to your `package.json`:

```json
{
  "scripts": {
    "impact": "barringer analyze",
    "impact:sync": "barringer sync --git-hint",
    "impact:explain": "barringer explain"
  }
}
```

---

## 🚀 Key Features

- ⚡ **Sub-Millisecond Reverse Traversal:** Incremental SQLite WAL storage paired with a zero-SQL `graph.csr.bin` (`Uint32Array`) cache delivers **0.0735 ms** reverse BFS (**144x faster** than recursive SQLite CTEs) and **~101–188 ms** end-to-end warm queries on 5,000+ files.
- 🧩 **Native-Speed Multi-Framework Parsing:** Uses `oxc-parser` (`rawTransfer: true`), `@vue/compiler-sfc`, `oxc-resolver`, and `worker_threads` parallel cold builds (`>= 250` files) across TypeScript, Vue `<script setup>`, Nuxt 4 `extends` layers & auto-imports, Nitro `server/utils/*` & `server/api/*`, CommonJS `require()`, and Prisma models.
- 🎯 **Tri-Channel Symbol Precision (`valueHash`, `typeHash`, `styleHash`):** Ignores comments, formatting, and whitespace completely. Type-only edits route to `typecheck` alone; CSS/`<style>` edits isolate `component` + E2E specs; barrel re-exports (`export *`) and private helpers never leak unrelated exports.
- 🛡️ **Transitive `vi.mock()` Verification:** Forward-verifies test reachability around full `vi.mock()` / `jest.mock()` boundaries to prune false-positive unit tests while keeping `importOriginal`, `vi.spyOn`, and unmocked diamond branches active.
- 🧠 **Hybrid GBDT Decision Layer:** A pure-TypeScript Gradient Boosted Decision Tree scores grey-zone Playwright E2E specs (`must-run`, `high-priority`, `low-priority`) with exact Saabas per-feature attribution in `barringer explain` — and **never** overrides or drops deterministic edges.
- 🚦 **Two-Tier Fail-Open Safety:** Lockfiles, root `package.json`, `turbo.json`, `.env`, and CI workflows escalate globally; workspace `nuxt.config.*`, `vitest.config.*`, `app/plugins/**`, `app/middleware/*.global.*`, `prisma/migrations/**`, syntax errors, and dynamic `import(expr)` escalate only the owning workspace and its reverse dependents.
- 📈 **Dynamic V8/Istanbul Coverage Overlay:** `ingest-coverage` unions per-test runtime coverage edges on top of static graph traversal on runtime diffs (while still ignoring comments, formatting, and type-only changes).
- 🔄 **CI Cache & Durable Telemetry:** Built-in `record-ci`, `export-history`, `import-history`, and `train` commands let ephemeral GitHub Actions runners stream JSONL co-failure telemetry and periodically retrain the GBDT scorer.

---

## 🔍 How It Works

Barringer separates **hard deterministic symbol dependencies**, **probabilistic E2E selection**, and **fail-open escalation** into strict execution channels:

| Signal / Channel | What It Tracks | Targets Triggered | False-Positive Traps Eliminated |
| --- | --- | --- | --- |
| **`valueHash`** | Runtime bindings, `<template>` AST, Nuxt auto-imports, `provide`/`inject`, Prisma models, `__module_init__` | Deterministic unit, component, routes, typecheck | Comments, formatting, quote styles, dead private helpers |
| **`typeHash`** | `import type`, `interface`, `type` aliases, parameter & return annotations | Affected `typecheck` workspaces **only** | Prevents full Vitest & Playwright runs on type refactors |
| **`styleHash`** | `<style>` blocks, `.css` files, `@import` theme chains | `component` tests & E2E candidates **only** | Zero pure unit tests triggered on styling changes |
| **`vi.mock()` Guard** | Full mocks vs. `importOriginal` / `importActual` / `vi.spyOn` | Forward-reachable unmocked branches only | Prunes tests behind direct and transitive full mocks |
| **GBDT E2E Scorer** | 12 graph, route, `page.route(...fulfill)`, & co-failure features | `must-run`, `high-priority`, `low-priority` Playwright specs | Skips E2E specs that stub changed endpoints via `fulfill()` |
| **Tier 1 / 2 Fail-Open** | Lockfiles, root configs, `.env`, `nuxt.config.*`, global middleware, `import(expr)` | Global escalation or workspace-scoped escalation | Prevents silent false negatives outside static AST reach |

---

## 💻 Common Commands

```bash
# 1. Cold parallel build of the continuous SQLite + CSR graph
barringer build --root .

# 2. Incremental sync (re-parses only modified, added, or deleted files)
barringer sync --root . --git-hint

# 3. Analyze working tree or commit range blast radius
barringer analyze --root .
barringer analyze --root . --base origin/main --head HEAD --config barringer.config.json --json

# 4. Explain exact symbol provenance chain or Saabas GBDT feature scores
barringer explain apps/web-app/test/component/CheckoutPage.spec.ts
barringer explain apps/web-app/tests/e2e/checkout.spec.ts

# 5. Overlay V8/Istanbul coverage & manage durable CI co-failure history
barringer ingest-coverage coverage/per-test-map.json --root .
barringer record-ci --results playwright-results.json --base origin/main --head HEAD --append-jsonl history.jsonl
barringer export-history --out history.jsonl
barringer import-history --in history.jsonl
barringer train --root . --history ci-cofailures.json
```

---

## 📊 Verified Benchmarks & Audits

### 1. Ground-Truth Oracle Audit (`fixtures/blast-radius-lab`: 300 files, 86 curated scenarios)

| Metric | Measured Result | Notes |
| --- | ---: | --- |
| **Scenarios Passed** | **86 / 86 (100.00%)** | TS, Vue SFC, Nuxt 4, Nitro, Prisma, CJS, `provide`/`inject`, mocks, coverage, fail-open |
| **Deterministic Recall** | **100.00% (`162 / 162`, `0 FN`)** | Zero missed deterministic test chains |
| **FP Trap Rejection Rate** | **100.00% (`165 / 165`, `0 FP`)** | Unused barrel exports, Prisma sibling models, comments, formatting, `vi.mock()`, type-only |
| **Typecheck / Fail-Open / E2E** | **100.00% / 100.00% / 100.00%** | Live API specs separated from `page.route(...fulfill)` mocked specs |
| **Warm Query Latency** | **23.49 ms avg / 30.17 ms p95** | Full diff + sync + CSR + BFS + mock check + GBDT inference |

### 2. Execution-Backed Mutation Oracle (`71` Real Vitest Files, `26` Semantic Mutants)

Verified in [mutation-oracle.ts](./benchmarks/mutation-oracle.ts) by running the full 71-file Vitest suite against each mutant and asserting `killedBy ⊆ blastRadius.impacted.unitTests`:

| Metric | Measured Result |
| --- | ---: |
| Mutants Evaluated / Killed by Vitest | **26 / 25** (`67` total test-file kills) |
| **Empirical Mutation Recall** | **100.00% (`67 / 67` kills predicted, `0` escaped)** |
| **Unit Suite Reduction** | **93.88% avg / 95.80% median** (out of 71 unit test files) |

### 3. Synthetic Scale Benchmark (`5,007` files, `6,997` symbols, `10,838` edges)

| Operation / Diff Size | Measured Result | Breakdown |
| --- | ---: | --- |
| **Cold Build (`5,007` files)** | **864.05 ms** | `3,967.6 KB` disk (`graph.db` + `graph.csr.bin`), `111.3 MB` heap |
| **Warm Query — Small (`1` file)** | **101.61 ms** median | `sync`: `26.79 ms`, `analyze`: `14.74 ms` |
| **Warm Query — Medium (`15` files)** | **120.10 ms** median | `sync`: `35.11 ms`, `analyze`: `19.88 ms` |
| **Warm Query — Large (`100` files)** | **187.96 ms** median | `sync`: `61.53 ms`, `analyze`: `26.59 ms` |
| **`explain` Query Latency** | **107.52 ms** | 4-hop provenance reconstruction |

### 4. Real-World 200-Commit Production Monorepo Replay (`6,240` files, `20,573` symbols, `49,341` edges)

Replayed across **200 real historical commits** on a 6,240-file production Nuxt 4 + Nitro + Prisma monorepo (`555` routes, `68` E2E specs) vs a coarse workspace-level CI planner:

| Metric | Measured Result |
| --- | ---: |
| **Parallel Cold Build (`worker_threads`)** | **8,368.92 ms** (down from `14,353.34 ms` single-threaded; `9,021.7 KB` disk) |
| **Query Latency (`200` commits)** | **140.86 ms median / 589.51 ms p95** |
| **Fail-Open Breakdown** | `94` deterministic (`none`), `48` workspace-scoped (`scoped`), `58` global (`global`) |
| **Unit Test Executions Saved** | **37.2% fewer** (`45,176` vs `71,935` across 200 commits) |
| **Component Test Executions Saved** | **33.4% fewer** (`43,462` vs `65,239` across 200 commits) |
| **Playwright E2E Executions Saved** | **34.6% fewer** (`6,344` vs `9,695` across 200 commits) |

---

## 🛠️ GitHub Actions CI

Ready-to-use workflows live under [templates/github/](./templates/github/) for the recommended 3-stage rollout:

1. **[barringer-main-cache.yml](./templates/github/barringer-main-cache.yml):** Runs incremental `barringer sync --git-hint` on `main`, caches `.barringer/`, and retrains the GBDT scorer from JSONL history.
2. **[barringer-pr-shadow.yml](./templates/github/barringer-pr-shadow.yml):** Non-blocking PR shadow mode that verifies zero false negatives against real Vitest failures before enforcement.
3. **[barringer-pr-enforce.yml](./templates/github/barringer-pr-enforce.yml):** Production PR gate exporting impacted `unit_tests`, `component_tests`, `e2e_specs`, and `typecheck_workspaces`.

Example `.github/workflows/barringer.yml` excerpt:

```yaml
- uses: actions/cache/restore@v4
  with:
    path: .barringer
    key: barringer-main-${{ github.base_ref }}-${{ github.event.pull_request.base.sha }}
    restore-keys: |
      barringer-main-

- id: barringer
  run: |
    npx barringer analyze \
      --root . \
      --base "origin/${{ github.base_ref }}" \
      --head HEAD \
      --json > barringer.json
```

---

## ⚙️ Configuration

Customize fail-open rules, doc ignores, custom workspace routing, and E2E probability thresholds via `barringer.config.json` (backward-compatible with `blast-radius.config.json` or `--config <path>`):

```json
{
  "extraGlobalFailOpenPatterns": ["^biome\\.json$"],
  "extraScopedFailOpenPatterns": ["^apps/web/i18n/"],
  "scopedWorkspaceRules": [
    {
      "pattern": "^scripts/ci-codegen\\.ts$",
      "workspaces": ["packages/domain"]
    }
  ],
  "extraDocIgnorePatterns": ["^CHANGELOG\\.md$"],
  "e2eMustRunThreshold": 0.65,
  "e2eHighThreshold": 0.35
}
```

---

## 🔌 Programmatic API

Embed Barringer directly inside custom CI scripts, release tooling, or Turborepo orchestrators:

```typescript
import {
  buildGraph,
  syncGraph,
  analyzeBlastRadius,
  explainTarget,
} from "barringer";

await syncGraph("./my-monorepo", { gitHint: true });

const impact = await analyzeBlastRadius("./my-monorepo", {
  baseRef: "origin/main",
  headRef: "HEAD",
});

console.log("Fail-open scope:", impact.failOpen.scope);
console.log("Unit tests:", impact.impacted.unitTests);
console.log("Component tests:", impact.impacted.componentTests);
console.log("Prioritized E2E:", impact.e2e.filter((e) => e.tier !== "low-priority"));

const why = await explainTarget(
  "./my-monorepo",
  "apps/web-app/tests/e2e/checkout.spec.ts",
);
console.log(why.chain, why.e2eScore);
```

---

## 🌐 Framework & Tooling Support

- **Vue.js & Nuxt:** Vue 3 (`<script setup>`, `<template>`, `<style scoped>`, `provide`/`inject`, `defineAsyncComponent`), Nuxt 4 `extends` layers, client auto-imports, and Nitro `server/utils/*` + `server/api/*` routes.
- **Data & Types:** TypeScript (`import type`, interfaces, tsconfig path aliases), Prisma (`schema.prisma` model-level tracking + `.model.op()` detection), and CommonJS `require()`.
- **Test Runners:** Vitest, Jest, and Playwright (`page.goto()`, API route matching, `page.route(...fulfill)` mock pruning, `@tag` overlap).
- **Monorepos:** pnpm, npm, yarn workspaces, and Turborepo topologies on Node.js `>= 24.0.0`.

---

## 📚 Documentation & Resources

- **[Architecture & Phase 1 Design Record](./ARCHITECTURE.md)**
- **[GitHub Actions Workflow Templates](./templates/github/)**
- **[Ground-Truth Oracle & Mutation Harness](./benchmarks/)**
- **[300-File Benchmark Lab & 86 Scenarios](./fixtures/blast-radius-lab/)**

---

## 🤝 Credits & Acknowledgements

- Created and maintained by [Remy Martin Lagerweij](https://github.com/remylagerweij).

## 📄 License

[MIT](https://github.com/remylagerweij/barringer/blob/main/LICENSE) © [Lagerweij Technologies](https://github.com/remylagerweij)
