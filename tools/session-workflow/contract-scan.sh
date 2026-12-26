#!/usr/bin/env bash
# contract-scan.sh <repo dir> <commit>: the counts tests/storage/query-contract-inventory.test.ts checks, read from the commit
# itself (no checkout, no install). Cloud branches may not touch the allowlist, so CI goes red on any count that fell.
# exit 0 equal, 10 only lower (the main session lowers the allowlist), 11 something rose.
set -e; t=$(mktemp -d); trap 'rm -rf "$t"' EXIT
git -C "$1" archive "$2" packages/storage/src tests/helpers/query-contract-scan.ts tests/storage/fixtures/query-contract-allowlist.json package.json | tar -x -C "$t"
cat > "$t/run.mjs" <<'J'
import { readFileSync } from "node:fs";
import { scanQueryContract } from "./tests/helpers/query-contract-scan.ts";
const allow = JSON.parse(readFileSync("tests/storage/fixtures/query-contract-allowlist.json", "utf8")), found = scanQueryContract(process.cwd());
let up = false, down = false;
for (const f of new Set([...found.keys(), ...Object.keys(allow)])) {
  const a = found.get(f) ?? { offset: 0, selectStar: 0, orCursors: 0, windows: [] }, e = allow[f];
  for (const k of ["offset", "selectStar", "orCursors"]) {
    const n = e?.[k]?.count ?? 0;
    if (a[k] !== n) { console.log(`${f}: ${k} ${n} → ${a[k]}`); if (a[k] > n) up = true; else down = true; }
  }
  const w = [...(e?.windows?.constants ?? [])].sort();
  if (JSON.stringify(a.windows) !== JSON.stringify(w)) { console.log(`${f}: windows ${JSON.stringify(w)} → ${JSON.stringify(a.windows)}`); up = true; }
}
process.exit(up ? 11 : down ? 10 : 0);
J
cd "$t"; set +e; node --no-warnings run.mjs; exit $?
