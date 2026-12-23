---
"barringer": minor
---

Select E2E specs by the routes they really open, and stop failing open for data files with known readers.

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
