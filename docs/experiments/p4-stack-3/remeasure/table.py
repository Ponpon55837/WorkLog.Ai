# Writes the table of register values from the logs in the first argument; remeasure.sh calls it.
import re,collections,json,os,sys
HERE=os.path.dirname(os.path.abspath(__file__))+'/'
S=sys.argv[1]+'/'
state=json.load(open(S+'measured-at.json'))
at=lambda k:state.get(k,'?')[:9]
def rd(f):
    o={}
    for l in open(f):
        m=re.match(r'FAIL (?:regression|stale record): (.*): (\w+) (\S+) against the ledger (\S+)',l)
        if m:o[(m[1],m[2])]=(m[3],m[4])
    return o
h=rd(S+'work.log');b=rd(HERE+'base-work.txt')
N={'executions':'執行','rows':'列','bytes':'位元組','vmSteps':'步','changes':'寫入','lockExecutions':'鎖內執行','lockVmSteps':'鎖內步'}
# Which commit changed what a case does, measured at every product commit, and what each brought. A change no line of
# whys.tsv explains leaves its case 待查; the class is worked out from the numbers, never written by hand.
SWEEP=json.load(open(HERE+'sweep.json'))
WHYS=[l.rstrip('\n').split('\t') for l in open(HERE+'whys.tsv')]
FOUR=('executions','rows','bytes','vmSteps')
def why(commit,c): return next((w for k,r,w in WHYS if commit.startswith(k) and re.search(r,c)),None)
def moved(c): return SWEEP.get(c,{'steps':[]})['steps']
def signed(d): return ' '.join(f'{N[m]} {v:+,}' for m,v in d.items() if v and m in FOUR)
def reason(c,ms):
    against=[[int(n)-int(l) for m in FOUR if m in ms for n,l in (h[(c,m)],) if n.isdigit() and l.isdigit()]]
    net=collections.Counter()
    for _,d in moved(c): net.update({m:v for m,v in d.items() if m in FOUR})
    against.append([v for v in net.values() if v])
    unseen=[k for k,d in moved(c) if d.get('vmSteps',0)<0 and '步數算不到' in (why(k,c) or '')]
    every=[v for ds in against for v in ds]
    better=every and all(v<=0 for v in every) and not unseen
    parts=[];small=collections.Counter();few=0;unknown=not moved(c)
    for k,d in moved(c):
        w=why(k,c);shown={m:v for m,v in d.items() if m in FOUR}
        if w is None: unknown=True
        if w and set(shown)<={'vmSteps'} and abs(shown.get('vmSteps',0))<max(3,abs(net['vmSteps'])/20) and len(moved(c))>2:
            small.update(shown);few+=1;continue
        if shown: parts.append(f"{k} {w or '原因未查'}：{signed(shown)}")
    if few: parts.append(f'其餘 {few} 個提交合計：{signed(small) or "互相抵銷"}')
    down=[N[m] for m in FOUR if net[m]<0];up=[N[m] for m in FOUR if net[m]>0]
    kind='待查' if unknown else '變好' if better else '必要'
    trade='' if unknown or better else f"；{'、'.join(up)}變多，換{'、'.join(down)}變少" if up and down else ''
    if unseen and not unknown: trade+='；步數變少的部分是工作移進 JS，不算變好'
    return '；'.join(parts) or '原因未查',kind+trade
cases=collections.OrderedDict()
for k in h: cases.setdefault(k[0],{})[k[1]]=1
A=[];B=[]
for c,ms in cases.items():
    ch=[];st=[]
    for m in ms:
        if m=='result':
            if h[(c,m)]!=b.get((c,m)): ch.append('結果摘要換新')
            continue
        n,l=h[(c,m)]; bv=b.get((c,m),(None,))[0]
        (st if bv==n else ch).append(f"{N[m]} {l}→{n}"+(f"（基準已是 {bv}）" if bv and bv!=n else ''))
    if [x for x in ch if x!='結果摘要換新']: A.append((c,ch+[x+'（基準已過期）' for x in st]))
    else: B.append((c,st,bool(ch)))
o=[]
p=o.append
p('## 1. packages/storage/bench/work-baseline.json');p(f'量測：{at("work")}，Node 26.15.1，5,000 個 Session。「舊→新」的舊值是登記檔現值。「first read after 5,000 dirty documents」的資料與量測範圍，以及它和拆解實驗的差別，見第 12 節「兩個問過的地方」。\n')
p('### 1a 這次改變的案例');p('| 案例 | 舊→新 | 原因｜分類 |');p('|---|---|---|')
kinds=collections.Counter()
for c,ch in A:
    r,k=reason(c,cases[c]); kinds[k[:2]]+=1; p(f"| {c} | {'；'.join(ch)} | {r} — {k} |")
NEW={'listSessionDecisions (every status, two words)':'決定清單照字搜尋（6ddc022f2）','getReportPage year':'報告頁（第 8 組）',"getReportList year (each list's first page)":'各清單第一頁合計','getReportList year (evidence of a rare text)':'找罕見字要讀完整段期間'}
for c,why in NEW.items():
    m=re.search(re.escape(c)+r': executions (\d+), rows (\d+), bytes (\d+), vmSteps (\d+)',open(S+'work.log').read())
    p(f'| {c} | 無→執行 {m[1]}、列 {m[2]}、位元組 {m[3]}、步 {m[4]} | 新案例：{why} — 必要 |')
p('| (fixture) 樣本指紋 | 2b4700af…→'+re.search(r'^\(fixture\) (\w{8})',open(S+'work.log').read(),re.M)[1]+'… | migration 93–99、樣本頁面的請求已結清，且作者編號改為固定（之後重跑都會是同一個值） — 必要 |')
p('\n### 1b 基準就已過期（036b0724c 量到的數字相同，不是這次造成）');p('| 案例 | 舊→新 |');p('|---|---|')
nores=0
for c,st,res in B:
    if st: p(f"| {c} | {'；'.join(st)}{'；結果摘要換新' if res else ''} |")
    else: nores+=1
p(f'\n另有 {nores} 個案例只有「結果摘要」要換新，數字都沒變：'+'、'.join(c for c,st,_ in B if not st)+'。')
print(len(A),len(B),nores)
p('\n## 2. packages/storage/bench/scale-derived-storage.json');p(f'量測：{at("scale")}。單位位元組。基準 0 項過期。record_changes 與它的索引少一半以上：沒有投影會讀的九種變更不再排進去，S 級 13,223→6,140 列（實測，a69176921） — 變好。其餘 ±數頁，原因是新資料表與編號順序改變後索引分頁不同（推論） — 必要（變大的屬放寬）。\n');p('| 級 | 名稱 | 舊→新 | 差 |');p('|---|---|---|---|')
for l in [*open(S+'scale.log'),*(l for l in open(S+'scale-l.log') if ' at L: ' in l)]:
    m=re.match(r'FAIL derived storage at (\w): (\S+) takes (\d+) bytes, registered as (\d+)',l)
    if m: n,q=int(m[3]),int(m[4]);p(f"| {m[1]} | {m[2]} | {q}→{n} | {(n-q)/q*100:+.1f}% |")
def cs(f): return [l.strip().split('FAIL ')[1] for l in open(f) if 'FAIL' in l]
H=cs(S+'cs.log');Bc=set(cs(HERE+'base-call-sites.txt'))
p('\n## 3. packages/storage/bench/call-sites/（measured.json、ledger.json、maintenance.json）')
sh=lambda x:x.split(': ',1)[1].replace('packages/storage/src/','')
new=[x for x in H if x.startswith('query without')];old=[x for x in H if not x.startswith('query without')]
p(f'量測：{at("cs")}。\n\n| 要登記幾條 | 要移除幾條 |\n|---|---|\n| {len(new)}（基準已有 {sum(x in Bc for x in new)}） | {len(old)}（基準已有 {sum(x in Bc for x in old)}） |\n\n`tests/storage/call-sites.test.ts` 的紅字把兩欄加在一起，所以會看到 {len(H)} 條。舊值新值以「函式:SQL 指紋」表示；多數是 `WorkIntelligenceStore` 改名 `AgentStore` 或同一函式文字改變；明列欄位（f46f2974c）只換了既有查詢的指紋，沒有新查詢。Agent 清單加總數（4ea04ddd2）多 8 條、移除 6 條：只有 `request-lists.ts` 的 `countRequests` 是新的 SQL；其餘是同一段 SQL 搬到新函式（總數與頁面拆開）。登在哪個檔由登記時的工作檢查與規模檢查決定。分類：必要。\n')
def grp(xs):
    g=collections.OrderedDict()
    for x in xs:
        s=sh(x);f,r=s.split('#',1); g.setdefault(f,[]).append(('*' if x in Bc else '')+r)
    for f,v in g.items(): p(f"- {f}："+'、'.join(v))
p('**要登記**（* 為基準已有）');grp(new)
# A point read needs no entry until a run reaches it, so only the logs of the runs name these.
listed={sh(x) for x in H}
seen=sorted({sh(l.strip()[5:]) for f in ('work.log','scale.log') for l in open(S+f) if l.startswith('FAIL reached by')}-listed)
seen=['reached: '+x for x in seen]
if seen: p(f'\n**也要登記**：依主鍵讀一筆，靜態掃描不要求登記，但量測時走到了，共 {len(seen)} 條');grp(seen)
origin={k:(c,t) for k,c,t in (l.rstrip('\n').split('\t') for l in open(S+'origins.tsv'))}
by=collections.Counter(('*','基準已有，這條分支沒有動') if x in Bc else origin[x.split(': ',1)[1]] for x in new)
p('\n**哪個提交帶進來**（只算「要登記」；看最後改到那段 SQL 的提交）\n\n規則是每一句查詢都要有情境走到，或在名單裡。改寫不能免登記，因為換個寫法還是一句查詢；量測走到的會自動寫進 measured.json，只有走不到的才要人手列。\n\n| 條數 | 提交 | 做了什麼 |\n|---|---|---|')
for (c,t),k in sorted(by.items(),key=lambda e:-e[1]): p(f"| {k} | {c} | {t or 'SQL 沒變，只是所在的函式搬移或改名'} |")
p('\n**要移除**（* 為基準已有）');grp(old)
stale=collections.OrderedDict()
for l in open(S+'scale.log'):
    m=re.match(r"FAIL (.*?)(?: \([^()]*\))? at (\w+): the answer's cost failed \((.*)\)$",l.strip())
    for name,x,y in re.findall(r'(?:^|; )([^;]+?): VM steps (\d+), but its answer costs (\d+)',m[3]) if m else []:
        stale.setdefault((name,re.sub(r' \((?:month|year|task|date range)\)$','',m[1])),[]).append((int(x),int(y)))
rows=['| 句子 | 路徑 | 不符的案例 | 量到－公式算的 | 相差最多的一筆 |','|---|---|---|---|---|']
for (name,path),v in stale.items():
    d=[x-y for x,y in v]; x,y=max(v,key=lambda e:abs(e[0]-e[1]))
    rows.append(f"| {name} | {path} | {len(v)} | {min(d):+,}～{max(d):+,} | 量到 {x:,}，公式算 {y:,} |")
gates=[l.strip()[5:] for l in open(S+'scale.log') if re.match(r'FAIL .*: (growth|aggregated|budget) gate failed',l)]
staletext=f'量測：{at("scale")}。共 {len({k[0] for k in stale})} 句。\n\n'+'\n'.join(rows)+'\n\n同一輪另外紅的關卡：\n\n'+'\n'.join('- `'+g+'`' for g in gates)
o.insert(0,open(HERE+'head.md').read().replace('@SHA@',state['last']));p(open(HERE+'tail.md').read().replace('@STALE@',staletext).replace('@EQ@',at('eq')).replace('@BYTES@',f"{int(state['bytesNow']):,}").replace('@ROOM@',f"{int(state['room']):,}"))
open(S+'register-draft.md','w').write('\n'.join(o))

known=(r"FAIL .* at \w+: the answer's cost failed",r'FAIL .* gate failed',r'FAIL (regression|stale record): .*: \w+ \S+ against the ledger',r'FAIL derived storage at',r'FAIL no (work|scale) scenario reaches',r'FAIL reached by (work|scale)')
for f in ('work.log','scale.log'):
    for l in open(S+f):
        if l.startswith('FAIL') and not any(re.match(k,l) for k in known): print('UNLISTED',f,l.strip()[:300])
print('kinds',dict(kinds))
