# Counting what a context leaves out: prototype and measurements

Red-team material for one design question; nothing here is product code. All data is synthetic.
Base commit: `78e9411f5cd86fe752312747dc6e4c706585c9a2`.

Make two built copies of the base commit (`pnpm install --frozen-lockfile && pnpm build`), `base` and `proto`, and in
`proto` run `git apply prototype.patch` before the build. `WI_REPO` selects the build a script loads. With `P3_SPEC=1`
the prototype follows the specification as it was written; without it, the corrected one.

| Command | What it shows |
| --- | --- |
| `WI_REPO=base node reproduce.mjs` | The empty lists and the wrong hint at the base commit |
| `WI_REPO=<build> node cases.mjs` | The fixed cases; prints the rules that fail |
| `WI_REPO=<build> node reach.mjs` | How many omitted records each named read reaches |
| `WI_REPO=<build> node noise.mjs <N>` | How large the count is for common words |
| `WI_REPO=<build> node boundary.mjs` | Cut query words, index behind, scan window |
| `WI_REPO=<build> node sizes.mjs` | Response characters |
| `WI_REPO=proto WI_BASE=base node property.mjs <first seed> <count>` | Random worlds with their own truth |
| `node seed.mjs <N> <dir>`, then `WI_REPO=<build> node run-cost.mjs <dir> <label>` | Statements, rows, bytes, VM steps, ms |
| `node run-mutants.mjs proto <scratch>` | Ten wrong versions and the case that catches each |

`property.mjs` checks about two worlds a second per process; run ranges of 125 seeds side by side.
