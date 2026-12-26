#!/usr/bin/env bash
# ui-verify.sh <worktree> <e2e spec>...   (12-26)  Run e2e specs with the Chromium this machine has: the repository pins a newer
# Playwright whose browser build is not installed here. Exit code is Playwright's own.
S=$(cd "$(dirname "$0")" && pwd); wt=$1; shift; cd "$wt" || exit 2
[ -z "$(git status --porcelain)" ] || { echo "ui-verify: 工作目錄不乾淨"; exit 2; }
export PATH=$S/nodes/node-v24.24.0-linux-x64/bin:$PATH; c=zz-local.playwright.config.ts; trap 'rm -f "$c"' EXIT
cat > "$c" <<'T'
import base from "./playwright.config.js";
const exe = { launchOptions: { executablePath: process.env.CHROME_BIN ?? "/opt/pw-browsers/chromium_headless_shell-1243/chrome-headless-shell-linux64/chrome-headless-shell" } };
export default { ...base, projects: base.projects?.map((p) => (p.name === "chromium" ? { ...p, use: { ...p.use, ...exe } } : p)) };
T
nice -n 5 pnpm exec playwright test -c "$c" --project=chromium --output=test-results/local --trace off "$@"; rc=$?
echo "ui-verify rc=$rc $(git rev-parse HEAD) $*" | tee -a "$S/collected/$(git rev-parse HEAD).e2e"; exit $rc
