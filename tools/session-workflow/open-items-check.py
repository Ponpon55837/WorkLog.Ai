#!/usr/bin/env python3
"""open-items-check.py merge | seed      (12-30, the user: 「你沒去看是因為系統沒提醒還是你就不看」)
The open items named work never handed out; the whole list was read again and again only to close what was done.
wi-open.tsv, one line per open item:  id8 <TAB> state <TAB> where
  state = now (owed before this merge) | phase5 | release | later;  where: claude/<branch>, #issue, or a file of redesign/
merge: refuses while an open item has no line, or one says now. An item leaves the table by being resolved in Work Intelligence."""
import json, os, re, subprocess, sys
S = os.path.dirname(os.path.abspath(__file__)); T = f"{S}/wi-open.tsv"; items = {}
def walk(x):
    if isinstance(x, dict):
        if "id" in x and isinstance(x.get("text"), str): items[x["id"]] = x["text"]
        for v in x.values(): walk(v)
    elif isinstance(x, list):
        for v in x: walk(v)
    elif isinstance(x, str) and x[:1] in "{[":
        try: walk(json.loads(x))
        except ValueError: pass
page = 1
while True:
    p = f"{S}/wi-q/oi-read.json"; before = len(items)
    json.dump({"cmd": "call", "tool": "work_read", "arguments": {"operation": "work_list_outstanding_items", "arguments": {"projectRoot": "/home/user/WorkLog.Ai", "status": "pending", "page": page, "pageSize": 5}}}, open(p, "w"))
    r = subprocess.run(["bash", f"{S}/wi-send.sh", p], capture_output=True, text=True)
    if r.returncode: sys.exit("擋（待辦）：讀不到 Work Intelligence 的待辦：" + r.stdout[:200])
    for l in r.stdout.splitlines():
        if l.startswith("{"): walk(json.loads(l))
    if len(items) == before: break
    page += 1
json.dump(items, open(f"{S}/wi-q/oi-map.json", "w"), ensure_ascii=False)
rows = {f[0]: f for f in (l.rstrip("\n").split("\t") for l in (open(T, encoding="utf8") if os.path.exists(T) else [])) if len(f) >= 3}
if sys.argv[1:] == ["seed"]:
    for i, t in items.items():
        if i[:8] not in rows: print(i[:8], t[:200].replace("\n", " "), sep="\t")
    sys.exit(0)
bad = [(i, t, "沒有分類" if i[:8] not in rows else "這次合併前要做") for i, t in items.items() if i[:8] not in rows or rows[i[:8]][1] == "now" or not re.fullmatch(r"phase5|release|later", rows[i[:8]][1])]
for i, t, w in bad[:15]: print(f"擋（待辦）：{i[:8]} {t[:60]}：{w}")
if bad: print(f"擋（待辦）：共 {len(bad)} 筆，總共 {len(items)} 筆待辦"); sys.exit(1)
