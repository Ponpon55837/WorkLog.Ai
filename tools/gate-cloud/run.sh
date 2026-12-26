#!/usr/bin/env bash
# usage: run.sh <commit> [--base <old-commit>] | run.sh <commit> --head-full | run.sh <tip> --preflight
# Runs the plan from plan.sh in the repository at $REPO (default S/w-675) with Node $NODE_DIR, writes one ledger
# record keyed by tree:parent-tree, and exits non-zero unless every step passed.
# --head-full runs the full suites at the branch tip; impact mode refuses to start until the tip has one (rule:
# after a fix, run the whole suite at HEAD first, then re-gate earlier commits by impact).
# --preflight (12-24) takes about 8 minutes at the branch tip and judges what a long gate would find only after hours: the
# machine, the build, every package's coverage floor, equivalence and Scale S,M. Rule: start(any gate) => the tip of $BR
# has a passing preflight record. The static checks come first: on 12-24 three generated files that prettier refuses were
# found an hour into five gates. On 12-24 a stale dist, a missing core test and an illegal fixture each cost a head-full.
# GATE_STUB=1 (tests only): steps are not executed; a step fails when its name is in GATE_STUB_FAIL.
# 12-21: bash reads a script while running it, so editing run.sh during a run broke that run (EOF at line 47). Run from
# a private snapshot of the scripts instead; edits then reach only later runs.
if [ -z "${GATE_SNAPSHOT:-}" ]; then
  d=$(mktemp -d); cp "$(dirname "$0")"/{lib.sh,plan.sh,run.sh} "$d"/
  GATES_DIR=$(cd "$(dirname "$0")" && pwd) GATE_SNAPSHOT=$d exec bash "$d/run.sh" "$@"
fi
# 12-26: the comparison runs under /tmp, as on GitHub and where its values were recorded: an answer holds the project's path, and
# under a longer folder one Session no longer fitted its budget, so five acceptances stopped on a commit GitHub had passed.
# Every step's temporary files live under one directory named by this process, so a stopped run leaves nothing behind for
# long: the next run removes the directories whose process is gone (12-24: two stopped scale steps held 4.8 GB).
for d in /tmp/gate-[0-9]*; do [ -d "$d" ] && [ ! -d "/proc/${d##*-}" ] && rm -rf "$d"; done
export TMPDIR=/tmp/gate-$$; mkdir -p "$TMPDIR"
trap 'rm -rf "$GATE_SNAPSHOT" "/tmp/gate-$$"' EXIT
. "$GATE_SNAPSHOT/lib.sh"
S=/tmp/claude-0/-home-user-WorkLog-Ai/37d804dd-3511-54e1-ae60-d3e3aaa6f8aa/scratchpad
REPO=${REPO:-$S/w-675}; NODE_DIR=${NODE_DIR:-$S/nodes/node-v26.15.1-linux-x64}; BR=${BR:-claude/backend-redesign-1.8-a}
LOGS=${LOGS:-$GATES_DIR/logs}; mkdir -p "$LOGS"; cd "$REPO" || exit 2
# 12-21: two gates in one worktree (an amend while the first was still running) checked out under each other. One gate
# per worktree at a time; a second start fails at once instead of waiting.
exec 9>"$GATES_DIR/.lock-$(git rev-parse --show-toplevel | md5sum | cut -c1-8)"; flock -n 9 || { echo "run: another gate is running in this worktree; wait for it (ps aux | grep gates/run.sh)" >&2; exit 4; }
c=$(git rev-parse "$1^{commit}") || exit 2; shift
k=$(gate_key "$c"); steps=""; mode=""; tip=$(git rev-parse "$BR^{commit}") || exit 2
if [ "${1:-}" = --preflight ]; then
  mode=preflight; N24=${N24:-$S/nodes/node-v24.24.0-linux-x64}
  [ "$c" = "$tip" ] || { echo "run: the preflight is of the tip of $BR (${tip:0:8}), not ${c:0:8}" >&2; exit 3; }
  steps=$(printf '%s\t%s\n' machine '. "$GATE_SNAPSHOT/lib.sh"; machine_ready' build 'pnpm build' \
    static 'pnpm typecheck && pnpm lint && pnpm format:check && pnpm check:unused-exports && node scripts/check-work-baseline.mjs' \
    equivalence-check 'TMPDIR=/tmp node packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M' \
    scale 'pnpm run test:performance:scale -- --tier=S,M' typecheck-e2e 'pnpm typecheck:e2e' \
    coverage-rest "PATH=$N24/bin:\$PATH pnpm test:coverage:rest")
elif ! ledger_pass "$(gate_key "$tip")" '^preflight$' >/dev/null; then
  echo "run: the tip ${tip:0:8} of $BR has no passing preflight; run it first: run.sh ${tip:0:8} --preflight" >&2; exit 5
elif [ "${1:-}" = --head-full ]; then
  mode=head-full
  N24=${N24:-$S/nodes/node-v24.24.0-linux-x64}
  # 12-22 (user agreed to one local Node): the whole suite runs here on 24.24.0, the floor main releases with
  # (engines >=24.24.0 <25 || >=26.15.1), because this branch's CI still pins 24.22.3 and nothing else would run it.
  # CI runs the newest 26.x (storage) on the same SHA; merge-ff.sh names the checks it relies on.
  steps=$(printf '%s\t%s\n' \
    build 'pnpm build' coverage-rest "PATH=$N24/bin:\$PATH pnpm test:coverage:rest" coverage-storage "PATH=$N24/bin:\$PATH pnpm test:coverage:storage" \
    response-size 'pnpm test:response-size' \
    equivalence-determinism 'TMPDIR=/tmp node packages/storage/bench/equivalence/run.mjs --determinism --tier=W,S,M' \
    equivalence-check 'TMPDIR=/tmp node packages/storage/bench/equivalence/run.mjs --check --tier=W,S,M' \
    scale 'pnpm run test:performance:scale -- --tier=S,M,L' typecheck-e2e 'pnpm typecheck:e2e' scripts 'pnpm test:scripts' \
    skill-diff 'diff -rq .agents/skills/work-intelligence plugins/work-intelligence/skills/work-intelligence')
else
  if [ "${1:-}" = --base ]; then
    ledger_pass "$(gate_key "$tip")" '^head-full$' >/dev/null || { echo "run: impact re-gating needs a passing --head-full record for the branch tip ${tip:0:8} first" >&2; exit 3; }
    git merge-base --is-ancestor "$c" "$tip" || { echo "run: $c is not on $BR" >&2; exit 3; }
  fi
  plan=$(bash "$GATE_SNAPSHOT/plan.sh" "$c" "$@") || exit 2
  mode=$(echo "$plan" | sed -n '1s/^mode\t//p'); steps=$(echo "$plan" | sed 1d)
  if [ "$mode" = reuse ]; then echo "run: ${c:0:8} reuses the passing record for the same trees"; exit 0; fi
fi
base=""; [ "${1:-}" = --base ] && base=$(git rev-parse "$2^{commit}")
[ -z "$(git status --porcelain --untracked-files=no)" ] || { echo "run: the worktree has uncommitted changes; refusing to check out ${c:0:8}" >&2; exit 2; }
# Gating the commit already checked out (the usual case: an implementer gates the commit it just made) never moves HEAD,
# so its branch stays attached. Any other commit is checked out and the branch is restored on exit.
if [ "$(git rev-parse HEAD)" != "$c" ]; then
  cur=$(git symbolic-ref -q --short HEAD || git rev-parse HEAD); trap 'git checkout -q "$cur"; rm -rf "$GATE_SNAPSHOT" "/tmp/gate-$$"' EXIT; git checkout -q "$c" || exit 2
fi
results="[]"; pass=true
while IFS=$'\t' read -r name cmd; do
  [ -n "$name" ] || continue
  if [ -n "${GATE_STUB:-}" ]; then echo "$cmd" > "$LOGS/${c:0:8}-$name.log"; case " ${GATE_STUB_FAIL:-} " in *" $name "*) rc=1;; *) rc=0;; esac
  # 12-23: two gates in two worktrees ran 4 workers each on 4 cores and a 16 s test passed its 30 s limit in both. One
  # step at a time on the whole machine, so the workers never add up past the cores. -o: a child left behind cannot
  # keep the lock.
  else ( export PATH=$NODE_DIR/bin:$PATH; flock -o "$GATES_DIR/.cpu" bash -c "$cmd" ) > "$LOGS/${c:0:8}-$name.log" 2>&1; rc=$?; fi
  [ $rc = 0 ] || pass=false
  results=$(jq -c --arg n "$name" --argjson r $rc '. + [{name:$n, rc:$r}]' <<<"$results")
  echo "rc $rc $name"
  # Nothing after a machine or a build that is not ready says anything about the commit.
  [ $rc != 0 ] && case "$name" in machine|build) echo "run: stopped at $name"; break;; esac
done <<<"$steps"
jq -nc --arg key "$k" --arg sha "$c" --arg mode "$mode" --arg base "$base" --argjson steps "$results" --argjson pass $pass \
  --arg node "$(basename "$NODE_DIR")" --arg at "$(date -u +%FT%TZ)" '{key:$key, sha:$sha, mode:$mode, base:$base, steps:$steps, pass:$pass, node:$node, at:$at}' >> "$LEDGER"
$pass && echo "run: ${c:0:8} $mode passed" || { echo "run: ${c:0:8} $mode FAILED"; exit 1; }
