#!/usr/bin/env bash
# usage: plan.sh <commit> [--base <old-commit>]   (run inside the repository)
# Prints the gate plan, one step per line: "<name>\t<command>". First line is "mode\t<reuse|full|impact>".
# reuse : a passing record exists for the same key (same tree and parent tree).
# impact: --base given, the base key has a passing full or impact record, and Δ = files differing between the
#         base and this commit (tree and parent tree) are all impact_ok_path. Steps: build, typecheck, lint, format,
#         unused, work baseline, plus test:work/test:work:cold when Δ touches product src, Scale S,M when Δ touches
#         a migration or the schema, and vitest on related(Δ) ∪ fs-readers for each config.
# full  : anything else (the per-commit gate, plus the fs-reader tests that --changed cannot see).
. "$(dirname "$0")/lib.sh"
c=$1; shift; base=""; [ "${1:-}" = --base ] && base=$2
k=$(gate_key "$c") || { echo "plan: no such commit $c" >&2; exit 2; }
if ledger_pass "$k" '^(full|impact)$' >/dev/null; then printf 'mode\treuse\n'; exit 0; fi
common() { printf 'build\tpnpm build\ntypecheck\tpnpm typecheck\nlint\tpnpm lint\nformat\tpnpm format:check\nunused\tpnpm check:unused-exports\nbaseline\tnode scripts/check-work-baseline.mjs\n'; }
readers=$(fs_reader_tests "$c" | tr '\n' ' ')
# The multi-process stress test is in no vitest config the steps below read; its 6 s form takes about 15 s.
stress() { grep -qE '^(tests/stress/|packages/storage/src/(projector/|backup|change-map|schema-migrations|database-[a-z-]+\.ts|[a-z-]*deletion))' && printf 'stress\tWI_SQLITE_STRESS_SECONDS=6 TMPDIR=/tmp pnpm run test:sqlite-stress\n'; }
vitest_steps() { # $1 = files whose importers must run (vitest related); fs-reader tests run by name.
  local cfg n t d pat
  for cfg in $(test_configs "$c"); do
    n=$(basename "$(dirname "$cfg")"); pat=$(config_dirs "$c" "$cfg" | paste -sd'|')
    [ -n "$pat" ] || { echo "plan: $cfg includes no tests/ folder this script can read" >&2; exit 2; }
    printf 'related-%s\tpnpm exec vitest related --run --root . --config %s --passWithNoTests --maxWorkers=4 %s\n' "$n" "$cfg" "$1"
    t=$(tr ' ' '\n' <<<"$readers" | grep -E "^($pat)/.*\.test\.ts$" | tr '\n' ' ')
    [ -n "${t// }" ] && printf 'readers-%s\tpnpm exec vitest run --root . --config %s --maxWorkers=4 %s\n' "$n" "$cfg" "$t"
  done
  d=$(plain_dirs "$c" | tr '\n' ' ')
  [ -n "${d// }" ] && printf 'plain\tpnpm exec vitest run --root . --maxWorkers=4 %s\n' "$d"; }
mode=full
if [ -n "$base" ]; then
  bk=$(gate_key "$base") || { echo "plan: no such base $base" >&2; exit 2; }
  if ledger_pass "$bk" '^(full|impact)$' >/dev/null; then
    delta=$( { git diff --name-only "$base" "$c"; git diff --name-only "$(parent_or_empty "$base")" "$(parent_or_empty "$c")"; } | sort -u)
    ok=1; for f in $delta; do impact_ok_path "$f" || { ok=0; echo "plan: $f is outside the impact paths; full gate" >&2; break; }; done
    [ -n "$delta" ] || ok=0
    [ $ok = 1 ] && mode=impact
  else echo "plan: base $base has no passing record; full gate" >&2; fi
fi
printf 'mode\t%s\n' "$mode"; common
if [ $mode = full ]; then
  printf 'work\tpnpm run test:work\ncold\tpnpm run test:work:cold\n'
  changed=$(git diff --name-only "$(parent_or_empty "$c")" "$c" | tr '\n' ' ')
  vitest_steps "$changed"; tr ' ' '\n' <<<"$changed" | stress
  git diff --name-only "$(parent_or_empty "$c")" "$c" | grep -qE 'migration|database-schema' && printf 'scale\tpnpm run test:performance:scale -- --tier=S,M\n'
else
  echo "$delta" | grep -qE '^(packages/storage/src|apps/mcp/src|apps/server/src)/' && printf 'work\tpnpm run test:work\ncold\tpnpm run test:work:cold\n'
  vitest_steps "$(echo $delta)"; echo "$delta" | stress
  echo "$delta" | grep -qE 'migration|database-schema' && printf 'scale\tpnpm run test:performance:scale -- --tier=S,M\n'
fi
exit 0
