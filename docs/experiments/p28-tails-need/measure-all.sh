#!/bin/sh
# 三種規模、兩種資料；兩條平行，避免搶核心讓毫秒失真。用法：sh measure-all.sh <庫的資料夾> <輸出資料夾>
here=$(dirname "$0")
mkdir -p "$2"
stream() {
  for count in 1000 20000 100000; do
    timeout 900 node --no-warnings "$here/measure.mjs" "$1" "$count" "$3" --budget=12000 > "$2/$3-$count.jsonl" 2>&1 || exit 1
  done
}
stream "$1" "$2" general &
first=$!
stream "$1" "$2" same-name &
second=$!
status=0
wait $first || status=1
wait $second || status=1
exit $status
