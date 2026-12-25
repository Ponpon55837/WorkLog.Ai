#!/usr/bin/env bash
# Runs the experiment on f868c3e6 (#682) in a worktree of its own: baseline, prototype, wrong versions, cost.
# usage: docs/experiments/w2-setup-owner/run.sh <empty folder>   (Node 26.15.1 and pnpm on PATH)
set -uo pipefail
here=$(cd "$(dirname "$0")" && pwd)
work=${1:?a folder that does not exist yet}
git -C "$here" worktree add --detach "$work" f868c3e64bc1bfb1850277ccf025bd583ada67d1 || exit 1
mkdir -p "$work/docs/experiments/w2-setup-owner"
cp "$here"/* "$work/docs/experiments/w2-setup-owner/"
cd "$work" || exit 1
pnpm install --frozen-lockfile && pnpm build || exit 1
cp -r packages/agent-setup packages/agent-setup-base
git apply docs/experiments/w2-setup-owner/prototype.patch || exit 1
pnpm --filter ./packages/agent-setup build || exit 1
config=docs/experiments/w2-setup-owner/vitest.config.ts
echo "== baseline: red is expected"
SETUP_OWNER_PACKAGE=agent-setup-base SETUP_OWNER_HISTORIES=60 timeout 110 npx vitest run --config $config
echo "== prototype: green is expected"
timeout 110 npx vitest run --config $config
echo "== wrong versions: every one red is expected"
timeout 115 node docs/experiments/w2-setup-owner/mutants.mjs
echo "== cost"
timeout 60 node docs/experiments/w2-setup-owner/cost.mjs agent-setup-base agent-setup
