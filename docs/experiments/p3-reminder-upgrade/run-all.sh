#!/bin/sh
# Everything model.out holds. Needs WI_BASE_ROOT and WI_PATCHED_ROOT (README.md). sh run-all.sh [depth] > model.out
cd "$(dirname "$0")" || exit 1
export NODE_OPTIONS=--disable-warning=ExperimentalWarning
depth=${1:-3}
out=$(mktemp -d)
for part in 1 2 3 4; do node run-model.mjs "$depth" "$part/4" > "$out/$part" & done
wait
echo "窮舉：先隱藏或延後，再接 $depth 步；六種提醒，升級可在任一步"
node -e '
const parts = [1, 2, 3, 4].map((part) => JSON.parse(require("fs").readFileSync(`${process.argv[1]}/${part}`, "utf8")));
const sum = (key) => parts.reduce((total, part) => total + part[key], 0);
console.log(`歷史 ${sum("histories")}（其中 ${sum("skipped")} 條有做不到的一步，不算）`);
console.log(`狀態 ${sum("states")}，比對 ${sum("checks")} 次，反例 ${sum("failures")}`);
for (const line of parts.flatMap((part) => part.examples)) console.log(`反例 ${line}`);
' "$out"
rm -r "$out"
node run-machines.mjs
echo
echo "1.7.36 寫的真檔"
node run-released.mjs
echo
echo "錯版（深 2 步，找到第一個反例就停）"
node run-mutants.mjs 2
