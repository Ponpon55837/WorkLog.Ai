#!/bin/sh
# 24,000 steps in sixteen processes, four at a time. Then the wrong versions random histories can see (the others: run-wrong.mjs).
cd "$(dirname "$0")" || exit 2
seq 101 116 | xargs -P "${JOBS:-4}" -I{} sh -c 'timeout 120 node run-walk.mjs {} 1500 $((2 + {} % 2)) 2>&1 | cut -c1-600'
echo "--- wrong versions: each line must say wrongs > 0"
printf '%s\n' "both stays in review" "time compares" "NULL is the empty set" "one confirmation covers all" "the import fills seen" "confirm reverses the contradictions" "a Session's own use settles" |
  tr '\n' '\0' | xargs -0 -P "${JOBS:-4}" -I{} sh -c 'WRONG="$1" timeout 120 node run-walk.mjs 7 1000 2 2>&1 | grep -oE "\"wrong\":\"[^\"]*\"|\"wrongs\":[0-9]+|Error.*" | tr "\n" " "; echo' _ {}
