# uirun.sh <worktree> <script>: serves the built app on an empty database and runs a screenshot script against it.
# HOME is the run's own folder: the server stores the display language there, and a test run at the same time took that for a leak (12-27).
cd $1; D=$(mktemp -d); export PATH=/tmp/worklog/nodes/node-v26.15.1-linux-x64/bin:$PATH NO_PROXY=127.0.0.1
HOME=$D WORK_INTELLIGENCE_PORT=4691 WORK_INTELLIGENCE_DB=$D/a.sqlite WORK_INTELLIGENCE_BACKUP=off WORK_INTELLIGENCE_BACKUP_DIR=$D/b WORK_INTELLIGENCE_ALLOWED_ORIGINS= node tests/e2e/server.mjs >$D/log 2>&1 & SP=$!
for i in $(seq 20); do curl -sf http://127.0.0.1:4691/api/health >/dev/null && break; sleep 0.5; done
B=http://127.0.0.1:4691 timeout 100 node $2 2>&1 | tail -14; kill $SP; tail -3 $D/log
