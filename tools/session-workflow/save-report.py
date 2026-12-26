# save-report.py <unique heading> <out file>: newest cloud report in the main transcript whose text contains the heading.
# The transcript is this session's own: WI_TRANSCRIPT, or the one named by the session's id.
import json,sys,re,glob,os
f=os.environ.get('WI_TRANSCRIPT') or glob.glob(os.path.expanduser('~/.claude/projects/*/')+os.environ['CLAUDE_CODE_SESSION_ID']+'.jsonl')[0]
h=sys.argv[1]; best=lead=None
for l in open(f):
    if 'list_events' not in l and 'other-session' not in l: continue
    try: d=json.loads(l)
    except Exception: continue
    c=d.get('message',{}).get('content')
    if not isinstance(c,list): continue
    for b in c:
        if b.get('type')!='tool_result': continue
        t=b.get('content'); t=t if isinstance(t,str) else ''.join(x.get('text','') for x in t if isinstance(x,dict))
        for m in re.finditer(r'"(?:text|result)":\s*("(?:[^"\\]|\\.)*")',t):
            s=json.loads(m.group(1))
            if s.lstrip().startswith(h+'\n'): lead=s
            if h in s: best=s
best=lead or best
if not best:  # 太長的結果落在 tool-results：由新到舊找
    for q in sorted(glob.glob(f[:-6]+'/tool-results/*.txt'),key=os.path.getmtime,reverse=True):
        t=open(q,encoding='utf8',errors='replace').read()
        if h not in t: continue
        for m in re.finditer(r'"(?:text|result)":\s*("(?:[^"\\]|\\.)*")',t):
            s=json.loads(m.group(1))
            if h in s and len(s)>len(best or ''): best=s
        if best: break
assert best, 'not found'
open(sys.argv[2],'w').write(best+'\n'); print(len(best))
