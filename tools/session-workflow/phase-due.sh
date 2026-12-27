#!/usr/bin/env bash
# phase-due.sh <ref> <phase>   (12-27; 57 entries said "phase 3 removes this" and no card held them until the stack was nearly done)
#   due(e) <=> e is an entry of a file that excuses work, and it ends with this phase or an earlier one
#   held(e) <=> phase-due.tsv has "<the phase it ends with>⇥<case or *>⇥<gate or *>⇥<card>" for it, and the card's brief exists (or "asks/<file>")
# Exit 1 names every due entry nobody holds. closeout-check.sh asks for every open phase, so a phase starts with its list.
S=$(cd "$(dirname "$0")" && pwd); ref=$1 phase=$2; cd "$S/full-clone" || exit 2
git rev-parse -q --verify "$ref^{commit}" >/dev/null || { echo "phase-due: 沒有這個版本：$ref"; exit 2; }
for f in $(git ls-tree -r --name-only "$ref" packages/storage/bench | grep -E 'known-(violations|growth)\.json$'); do git show "$ref:$f" | FILE=$(basename "$f" .json) PHASE=$phase S=$S python3 -c '
import json,os,sys
S,phase,name=os.environ["S"],int(os.environ["PHASE"]),os.environ["FILE"]
rows=[l.rstrip("\n").split("\t") for l in open(S+"/phase-due.tsv") if l.strip() and not l.startswith("#")]
def phases(x):
    if isinstance(x,dict):
        for k,v in x.items():
            if k=="phase" and isinstance(v,int): yield v
            else: yield from phases(v)
    elif isinstance(x,list):
        for v in x: yield from phases(v)
def entries(x,path=()):
    if isinstance(x,dict):
        own=[p for k,v in x.items() if k in("excuse","to","phase") for p in phases({k:v})]
        if own: yield "/".join(path),x.get("gate","-"),max(own); return
        for k,v in x.items(): yield from entries(v,path+(k,))
    elif isinstance(x,list):
        for v in x: yield from entries(v,path)
def held(case,gate,end):
    for r in rows:
        if len(r)==4 and int(r[0])==end and r[1] in("*",case) and r[2] in("*",gate):
            c=r[3]; return os.path.exists(S+"/"+c if "/" in c else S+"/redesign/prompt-"+c+".md")
    return False
due=[(c,g,p) for c,g,p in entries(json.load(sys.stdin)) if p<=phase]
free=[d for d in due if not held(*d)]
print(f"{name}：第 {phase} 階段到期 {len(due)} 項，沒人負責 {len(free)} 項")
for c,g,p in free[:12]: print("  ",c,g,"第",p,"階段")
sys.exit(bool(free))' || bad=1; done; exit ${bad:-0}
