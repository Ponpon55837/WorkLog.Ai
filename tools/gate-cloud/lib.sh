#!/usr/bin/env bash
# Shared helpers for the evidence-based gates (2026-12-21, user: re-verify by actual change impact; scripts must be right).
# Evidence key: a gate result is a function of the commit's tree and its parent's tree (vitest --changed and
# `related` read the parent diff), so key = tree:parent-tree. A reworded or re-picked commit with the same two
# trees has the same key and reuses its evidence; nothing else does.
GATES_DIR=${GATES_DIR:-$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)}
LEDGER=${LEDGER:-$GATES_DIR/ledger.jsonl}
# parent_or_empty <commit>: the first parent, or the empty tree for a root commit (so diffs never fail).
parent_or_empty() { git rev-parse -q --verify "$1^" 2>/dev/null || git hash-object -t tree /dev/null; }
gate_key() { local c=$1 t p; t=$(git rev-parse "$c^{tree}") || return 1; p=$(git rev-parse "$c^^{tree}" 2>/dev/null || echo none); echo "$t:$p"; }
# ledger_pass <key> [mode-regex]: prints the newest passing record for the key (mode filter optional).
ledger_pass() { [ -f "$LEDGER" ] || return 1; jq -c --arg k "$1" --arg m "${2:-.}" 'select(.key==$k and .pass==true and (.mode|test($m)))' "$LEDGER" | tail -1 | grep . ; }
# machine_ready (in the worktree): what a gate needs of the machine; prints every fault, fails on any.
machine_ready() { local bad=0 g; g=$(df -BG --output=avail /tmp | tail -1 | tr -dc 0-9)
  [ "$g" -ge 15 ] || { echo "only ${g}G free, a head-full needs 15G"; bad=1; }
  [ ! -e .work-intelligence-build-in-progress ] || { echo "a build marker is left: $(cat .work-intelligence-build-in-progress)"; bad=1; }
  # Electron takes itself for installed only with path.txt beside dist (12-24: a copied dist alone turned one suite red).
  [ -x "apps/desktop/node_modules/electron/dist/$(cat apps/desktop/node_modules/electron/path.txt 2>/dev/null || echo none)" ] || { echo "Electron is not installed (path.txt and dist)"; bad=1; }
  [ -z "$(git ls-files --others --exclude-standard)" ] || { echo "untracked files:"; git ls-files --others --exclude-standard | head; bad=1; }
  return $bad; }
# Files that a commit may change while still allowing impact mode. Anything else (web, desktop, build config,
# package.json, lockfile, other packages, tests run by other vitest configs) falls back to the full gate. Shared
# tests/helpers and tests/fixtures do too: 57 file-reading tests of other configs (core, web, ...) may read them.
impact_ok_path() { case "$1" in tests/storage/*|tests/redesign/fixed/*|tests/mcp/*|tests/server/*|tests/scripts/*|\
  packages/storage/src/*|apps/mcp/src/*|apps/server/src/*) return 0;; *) return 1;; esac; }
# Tests that read repository files by path (fixtures, source scans) are invisible to the import graph that
# `vitest --changed`/`related` follow; this set is recomputed from the tree every run, never listed by hand.
# A test that imports such a helper, directly or through other helpers, reads files too. The set is closed over
# import specifiers (fixed point); the helpers are not handed to `vitest related`, because setup files load some of them
# into every test and `related` would then select the whole suite (first real run, 12-21: 337 of 337 storage files).
fs_reader_files() { git grep -lE 'readFileSync|readdirSync|globSync|readdir\(|opendirSync|readFile\(' "$1" -- tests | sed "s|^$1:||"; }
fs_reader_tests() { # <commit>: every test file that reads repository files itself or through a helper
  local c=$1 set new pat
  set=$(fs_reader_files "$c" | sort -u)
  while :; do
    pat=$(echo "$set" | grep -v '\.test\.' | sed -E 's|.*/||; s/\.(m?[jt]s)$//' | sort -u | paste -sd'|')
    [ -n "$pat" ] || break
    new=$( { echo "$set"; git grep -lE "from ['\"][^'\"]*/($pat)(\.m?[jt]s)?['\"]" "$c" -- tests | sed "s|^$c:||"; } | sort -u)
    [ "$new" = "$set" ] && break; set=$new
  done
  echo "$set" | grep -E '\.test\.(ts|mjs)$'; }
# owner(test file) = the tracked vitest config whose `include` holds its folder, else the root fallback. Computed from
# the tree, so no package's tests can be missing from the gate (12-23: a list of four configs missed web, agent-setup,
# desktop-core and shared). The stress suite is CI's own job.
test_configs() { git ls-tree -r --name-only "$1" | grep -E '/vitest\.config\.ts$' | grep -v '^tests/stress/'; }
config_dirs() { git show "$1:$2" | grep -oE '"tests/[A-Za-z0-9/_-]+/\*\*' | sed -E 's|^"||; s|/\*\*$||'; } # <commit> <config>
plain_dirs() { # <commit>: test folders no config includes; their packages run them through the root config
  local c=$1 cfg pat
  pat=$(for cfg in $(test_configs "$c") tests/stress/vitest.config.ts; do config_dirs "$c" "$cfg"; done | paste -sd'|')
  git ls-tree -r --name-only "$c" -- tests | grep -E '\.test\.ts$' | grep -vE "^($pat|tests/redesign/open)/" | cut -d/ -f1-2 | sort -u; }
