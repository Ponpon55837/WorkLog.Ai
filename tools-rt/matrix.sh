#!/bin/bash
# matrix.sh <tree> <out-dir> [vitest arguments]
# Runs every damaged-cell test of <tree> with the `node` on PATH. SUITES, FILES and CELLS narrow a run (see README.md).
set -u
T=$(cd "$1" && pwd) || exit 2
mkdir -p "$2" && O=$(cd "$2" && pwd) || exit 2
shift 2
export DAMAGED_CELLS=${CELLS-every}
cd "$T" || exit 2
{ git rev-parse HEAD; git status --short; node -p '"node " + process.version + " sqlite " + process.versions.sqlite'; echo "cells ${DAMAGED_CELLS:-sample}"; } | tee "$O/what.txt"
worst=0
for s in ${SUITES:-storage server mcp}; do
  c=apps/$s; [ "$s" = storage ] && c=packages/storage
  rm -f "$O/$s.jsonl"
  DAMAGED_CELLS_OUT="$O/$s.jsonl" node node_modules/vitest/vitest.mjs run --root . -c "$c/vitest.config.ts" \
    ${FILES:-tests/$s/damaged-cell} --testTimeout=1800000 --hookTimeout=600000 "$@" \
    --reporter=default --reporter=json --outputFile.json="$O/$s.json" > "$O/$s.log" 2>&1
  code=$?; [ $code -ne 0 ] && worst=1
  echo "$s exit $code" | tee -a "$O/what.txt"
  grep -E "^ +(Test Files|Tests|Duration)" "$O/$s.log"
done
exit $worst
