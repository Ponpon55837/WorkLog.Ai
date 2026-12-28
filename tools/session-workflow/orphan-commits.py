"""每個沒進主線的提交，新增的程式行有多少不在主線：>=60% 且 >=12 行才列。"""
import subprocess
g=lambda *a:subprocess.run(['git',*a],capture_output=True).stdout.decode('utf8','replace')
import sys
lines=sys.argv[1:]; have=set(); subj=set(g('log','--format=%s',*lines).splitlines())
for r in lines:
    for l in g('grep','-h','-I','',r,'--','packages','apps').splitlines(): have.add(l.strip())
done=set(); rows=[]
for ref in g('for-each-ref','--format=%(refname:short)','refs/remotes/origin/claude').split():
    if any(x in ref for x in ('proto','mock','ui-audit','ui-plan','windows-truth','reads-past','batch10-on-p4')) or ref in lines: continue
    for h in g('log','--no-merges','--format=%H',ref,'--not',*lines,'--','packages/*/src/*','apps/*/src/*').split():
        if h in done: continue
        done.add(h); s=g('log','-1','--format=%cs %s',h).strip()
        if s[11:] in subj or s[11:]+'' in {k[11:] for k in ()}: continue
        add=[l[1:].strip() for l in g('show','-U0','--format=',h,'--','packages/*/src/*','apps/*/src/*').splitlines() if l.startswith('+') and not l.startswith('+++')]
        add=[l for l in add if len(l)>30]; m=[l for l in add if l not in have]
        if len(m)>=12 and len(m)>=.6*len(add): rows.append((s,len(m),len(add),ref.split('claude/')[1]))
seen={}
for s,m,a,r in sorted(rows): seen.setdefault(s,(m,a,r))
for s,(m,a,r) in seen.items(): print(f"{s[11:]}\t{m}/{a} {r}")
