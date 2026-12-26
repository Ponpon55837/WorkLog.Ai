#!/usr/bin/env bash
# handoff-restore.sh <folder with the packed files> <new work folder>: rebuild the work folder in another container.
set -eu
P=$(cd "$1" && pwd); mkdir -p "$2"; S=$(cd "$2" && pwd); export LC_ALL=C.UTF-8
[ ! -e "$S/real/work.sqlite" ] || { echo "$S 已經有工作紀錄資料庫，不覆蓋；換一個空資料夾" >&2; exit 2; }
# An upload can put a prefix on a file's name (12-26: "_unchecked_2-data.tgz"); the hash below says whether it is the file.
while read -r _ n; do
  [ -e "$P/$n" ] || { m=$(find "$P" -maxdepth 1 -type f -name "*_$n"); [ -f "$m" ] && mv "$m" "$P/$n" || { echo "缺檔：$n" >&2; exit 2; }; }
done < "$P/SHA256SUMS"
(cd "$P" && sha256sum -c --quiet SHA256SUMS)
tar xzf "$P/1-workflow.tgz" -C "$S"; tar xzf "$P/2-data.tgz" -C "$S"
old=$(cat "$S/claude/old-scratchpad-path")
# Scripts, hooks and the broker name the old work folder by its full path; point them at the new one.
{ find "$S" -maxdepth 1 -type f -print0
  find "$S/gates" "$S/realuse" "$S/claude" "$S/redesign" "$S/data" -maxdepth 2 -type f ! -name '*.sqlite' ! -name '*.tgz' -print0; } \
  | { xargs -0 grep -lIZF -- "$old" || true; } \
  | while IFS= read -r -d '' f; do  # each file keeps its time: check-brief.sh tells by it which advice came after a review
      touch -r "$f" "$S/.time"; sed -i "s|$old|$S|g" "$f"; touch -r "$S/.time" "$f"; done
rm -f "$S/.time"
# The hook finds a brief by its full path; the new folder need not be called scratchpad.
sed -i "s#(/\[^ \]\*/scratchpad|S)/redesign#(/[^ ]*/scratchpad|$S|S)/redesign#" "$S/claude/hooks/gate.sh"
[ "$(grep -cF "|$S|S)/redesign" "$S/claude/hooks/gate.sh")" = 2 ] || { echo "gate.sh 的路徑樣式沒換成兩處" >&2; exit 2; }
mkdir -p "$S/real" "$S/safe" "$S/rel1736/app" "$S/nodes"; chmod 700 "$S/real" "$S/safe"
mv "$S/data/work.sqlite" "$S/data/broker1736.mjs" "$S/real/"; chmod 600 "$S/real/work.sqlite"
mv "$S"/data/notes-*.tgz "$S/safe/"; tar xzf "$S/data/work-intelligence-1.7.36.tgz" -C "$S/rel1736/app"
mv "$S/data/work-intelligence-1.7.36.tgz" "$S/rel1736/"; rmdir "$S/data"
for v in 24.24.0 26.15.1; do
  [ -d "$S/nodes/node-v$v-linux-x64" ] || curl -fsSL "https://nodejs.org/dist/v$v/node-v$v-linux-x64.tar.xz" | tar xJ -C "$S/nodes"
done
# Scripts take pnpm and Node 24 from /opt; the same release under another path gives the same results. CI pins pnpm 11.16.0.
N24=$S/nodes/node-v24.24.0-linux-x64
[ -x "$N24/bin/pnpm" ] || PATH=$N24/bin:$PATH "$N24/bin/npm" install -g --silent --prefix "$N24" pnpm@11.16.0
[ -e /opt/node-v24.24.0-linux-x64 ] || ln -s "$N24" /opt/node-v24.24.0-linux-x64
[ -d "$S/full-clone" ] || git clone -q https://github.com/Ponpon55837/WorkLog.Ai "$S/full-clone"
for f in "$P"/[0-9]-commits-*.bundle; do n=${f##*-commits-}  # a branch kept by an earlier restore keeps its name
  git -C "$S/full-clone" fetch -q "$f" "+refs/heads/*:refs/heads/kept/${n%.bundle}/*" '^refs/heads/kept/*'
  git -C "$S/full-clone" fetch -q "$f" '+refs/heads/kept/*:refs/heads/kept/*'
done
echo "還原完成：$S"
echo "hook 與代理設定在 $S/claude，還沒安裝：看過再放進 ~/.claude"
echo "原會話的工作紀錄服務停掉之後，才在這裡啟動（見交接文件第 4 節）"
