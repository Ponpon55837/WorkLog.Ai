"""找出做完卻沒有疊進任何一條主線的提交：以提交標題比對（疊合換號、解衝突後標題不變）。
用法：python3 orphan-work.py <主線 ref>...   在 clone 裡執行"""
import subprocess,sys,re
g=lambda *a:subprocess.run(['git',*a],capture_output=True,text=True).stdout
lines=sys.argv[1:]
base=g('merge-base','origin/main',lines[0]).strip()
norm=lambda s:re.sub(r'\s*\(#\d+\)$','',s.strip()).lower()
have=set(map(norm,g('log','--format=%s',*lines).splitlines()))
seen={}
for ref in g('for-each-ref','--format=%(refname:short)','refs/remotes/origin/claude').split():
    if ref in lines: continue
    miss=[]
    for row in g('log','--no-merges','--format=%H%x09%cs%x09%s',ref,'--not',*lines).splitlines():
        h,d,s=row.split('\t',2)
        if norm(s) in have: continue
        # Everything a release holds counts: tests, benches and CI too (12-30: a branch that only added tests was never listed).
        if not g('show','--format=','--name-only',h,'--','packages','apps','tests','scripts','.github','docs').strip(): continue
        miss.append((h,d,s))
    if miss: seen[ref]=miss
left=dict(seen); 
for ref,m in sorted(seen.items(),key=lambda x:x[1][0][1]):
    hs={h for h,_,_ in m}
    sup=[r for r,n in seen.items() if r!=ref and hs<{h for h,_,_ in n}]
    if sup: continue
    print(f"{ref.replace('origin/claude/',''):34} {len(m):3} {m[0][1]}  {m[0][2][:80]}")
