# barringer

## 1.0.1

### Patch Changes

- Commit `README.md` and `LICENSE` directly in `packages/barringer/` so `npmjs.com` renders package documentation and metadata properly.
- Normalize `bin.barringer` to `"dist/cli.js"` and remove `postpack` cleanup so npm 11 packaging emits zero warnings.

## 1.0.0

### Major Changes

- Initial public release of Barringer: continuous SQLite + binary CSR dependency graph, symbol-level tri-channel AST hashing (`valueHash`, `typeHash`, `styleHash`), transitive `vi.mock()` forward verification, hybrid pure-TS GBDT Playwright E2E scorer with Saabas attribution, V8/Istanbul dynamic coverage overlay, and two-tier fail-open escalation.
