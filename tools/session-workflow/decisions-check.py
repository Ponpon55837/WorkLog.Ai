#!/usr/bin/env python3
"""decisions-check.py payload <wi payload> | merge <repo> <sha> [release] | seed      (12-30, the user: 「有辦法透過hook來強化減少這種情況嗎」)
The user approved exact totals for people and Agents on 12-26; only the pages were handed out, and nothing asked about the rest.
decisions.tsv, one line per decision of the user:  key <TAB> state <TAB> where <TAB> text
  key = sha256(text)[:12]
  state = product | process | later | replaced
  where  product:  surface=evidence;...  for EVERY surface (網頁 Agent REST 桌面 資料 文件); evidence is
                     test:<path in the repo> | sha:<40 hex> | todo:<branch or #issue> | release:<branch> (owed until the release, not a phase merge) | na:<reason of 4+ characters>
         process: what holds it; later: #issue; replaced: key of the decision that took its place
payload: refuses to record a decision of the user that has no line (state todo is fine: it is then owed, not forgotten).
merge:   refuses while a decision has no line, a surface is missing or owed, or an evidence does not exist at <sha>."""
import hashlib, json, os, re, subprocess, sys
S = os.path.dirname(os.path.abspath(__file__)); T = f"{S}/decisions.tsv"; SURFACES = ["網頁", "Agent", "REST", "桌面", "資料", "文件"]
key = lambda text: hashlib.sha256(text.strip().encode()).hexdigest()[:12]
rows = {}
for l in open(T, encoding="utf8") if os.path.exists(T) else []:
    f = l.rstrip("\n").split("\t")
    if len(f) >= 4: rows[f[0]] = f
def shape(f):
    k, state, where, text = f[:4]
    if state == "process": return [] if len(where) >= 4 else ["流程類要寫由什麼守住"]
    if state == "later": return [] if re.search(r"#\d+", where) else ["之後做的要有 issue"]
    if state == "replaced": return [] if where in rows else ["取代它的那條不在表裡"]
    if state != "product": return [f"不認得的狀態 {state}"]
    have = dict(p.split("=", 1) for p in where.split(";") if "=" in p)
    out = [f"沒說 {s} 要不要做" for s in SURFACES if s not in have]
    for s, e in have.items():
        if not re.fullmatch(r"test:\S+|sha:[0-9a-f]{40}|(todo|release):(claude/\S+|#\d+)|na:.{4,}", e): out.append(f"{s} 的證據寫法不對：{e}")
    return out
def missing(f, repo, sha):
    if f[1] != "product": return []
    out = []
    for p in f[2].split(";"):
        s, e = p.split("=", 1); kind, v = e.split(":", 1)
        if kind == "release" and sys.argv[4:] == ["release"]: out.append(f"{s} 發佈前還沒做（{v}）")
        if kind == "todo": out.append(f"{s} 還沒做（{v}）")
        if kind == "test" and subprocess.run(["git", "-C", repo, "cat-file", "-e", f"{sha}:{v}"], capture_output=True).returncode: out.append(f"{s} 的測試不存在：{v}")
        if kind == "sha" and subprocess.run(["git", "-C", repo, "merge-base", "--is-ancestor", v, sha], capture_output=True).returncode: out.append(f"{s} 的提交不在這一版裡：{v[:9]}")
    return out
bad = []
if sys.argv[1] == "payload":
    d = json.load(open(sys.argv[2], encoding="utf8"))["arguments"]
    for x in ((d.get("arguments") or {}).get("workSummary") or {}).get("decisions") or []:
        if not isinstance(x, dict) or x.get("origin") != "user_requested": continue
        f = rows.get(key(x["text"])); why = shape(f) if f else ["不在 decisions.tsv"]
        bad += [f"{key(x['text'])} {x['text'][:60]}：{w}" for w in why]
elif sys.argv[1] == "merge":
    repo, sha = sys.argv[2:4]; wanted = {}
    p = f"{S}/wi-q/aud/user-122.tsv"
    for l in open(p, encoding="utf8"): wanted[key(l.rstrip("\n").split("\t")[2])] = l.split("\t")[2].strip()
    for k, t in wanted.items():
        if k not in rows: bad.append(f"{k} {t[:60]}：不在 decisions.tsv")
    for f in rows.values(): bad += [f"{f[0]} {f[3][:60]}：{w}" for w in (shape(f) or missing(f, repo, sha))]
else:
    for l in open(f"{S}/wi-q/aud/user-122.tsv", encoding="utf8"):
        t = l.rstrip("\n").split("\t")[2]; k = key(t)
        if k not in rows: print(k, "?", "?", t, sep="\t")
    sys.exit(0)
for b in bad: print("擋（使用者的決定）：" + b)
sys.exit(1 if bad else 0)
