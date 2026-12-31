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
Rp='報告總數改讀整段期間，跨期清單附真正總數，最新註記另讀並附真正總數（第 8 組、d1f6706dc、8b751c766）｜必要'
Pg='更新請求改為逐筆保存，讀頁時查等待中的請求（第 5 組）｜必要'
Ck='每個 Session 附上建立位置（第 11 組）｜必要'
At='Agent 清單第一頁開始附真正總數，多一次 COUNT（4ea04ddd2）｜必要'
Lk='報告來源附接續編號（899f2d605）；只在該頁有接續時才查整份，步 13,135→4,040｜必要'
G='原因未查｜待查'
Hs='附上全部檔案或資料夾有幾個：依檔案時多數一次索引，依期間或資料夾時從同一份分組數（併入 aa7c18687）｜必要'
V='只讀畫面用到的欄位，不再讀 vv、walk_seq 等欄，回應不變｜變好（量測）'
W='每次改內容多記一次「這台改了幾次」（匯入 core，schema 96）｜必要（讀碼）'
Cx='頁面多帶「等待中的請求」欄位，每次固定 +10～30 位元組；仍低於登記值（第 5 組）｜必要（讀碼）'
R={'report fixed-source context page':Lk,'listThreads (first page)':'第一頁回真正總數，改從連結兩端數（步 368,410→135,384）；執行次數反而下降（第 2–4 組）｜必要','listSessionsForAgent (all projects, Agent budget)':At+'；要數完所有專案的 Session','searchKnowledgeCompactForAgent (200 x 30 x 1,000-char appliesTo, page of 100)':At,
'searchKnowledgePages (words in page text)':'搜尋頁面附總數與來源待確認標記（第 6 組）｜必要',
'listKnowledgePages (staleness)':'每頁查等待請求並給精確筆數（第 5、13 組）｜必要','getAttention (mixed sources)':'更新請求改從請求表找頁面（第 5 組）｜必要（推論）',
'agentReview (200 possibly stale Knowledge: snapshot, first context page)':Ck,'getFileHistory (3 paths)':Ck,'daily: Session continued and read by an Agent':Ck+'；延續工作另查一次連結',
'daily: Knowledge page saved':'存檔逐筆結清請求，版本順序多查一次最大時間（第 5、14 組）｜必要','daily: Agent review':'接受 Knowledge 前確認來源沒作廢（第 13 組）；位元組比登記少｜必要（推論）',
'daily: Knowledge candidates':'寫入前確認來源 Session 沒作廢（第 13 組）｜必要（推論）','daily: Knowledge kept':'同上，直接記錄也確認來源（第 13 組）；步數 +0.05%｜必要（推論）',
'recall evaluator (snapshot + MCP recall/context)':'樣本頁面的請求已先結清，寫入變少（樣本改變，a9e5d905a）；步數 +0.01%｜必要（推論）',
'searchKnowledge (200 x 30 x 1,000-char appliesTo, 8 near-miss words)':'兩段文字的編號改成一次往前掃完（16c264b60）｜變好',
'searchKnowledge (staleness, Knowledge newer than 5,000 Sessions, project-wide breadth)':'同上｜變好'}
def reason(c):
    if c.startswith(('getSessionDetail','getSessionProjection')) or c=='listSessionDecisions (pending)': return V
    if c in ('daily: evidence and diagrams','daily: Session edits'): return W+'；附圖或改圖時另算一次整組圖表的內容'
    if c=='daily: metadata backfill': return W+'；收據另附沒收進這次請求的缺口數，建立請求時少掃一次（bafd441a5）'
    if c in ('daily: next steps and their cleanup','daily: reminder hidden and shown again'): return W
    if c.startswith('daily:') and c in R: return R[c]+'；'+W
    if c in R:return R[c]
    if c.startswith('getContext'):return Cx
    if c.startswith('compareBackup'):return '新資料表在兩邊各多算一列（第 5 組，migration 94）｜必要（讀碼）'
    if c=='report Agent context later page':return Lk
    if '500 pending decisions' in c:return '位元組與列數等於基準（登記早已過期）；步數比基準多 0.2%，因為多一欄的列要多走一格｜必要（位元組為量測，步數原因為推論）'
    if c.startswith('getHotspots'):return Hs
    if c.startswith('getReport') or 'report written' in c or 'what a period' in c or c=='report Agent context budget':return Rp
    if 'nowledgePageContext' in c or 'more Knowledge pages' in c:return Pg
    return G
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
p('## 1. packages/storage/bench/work-baseline.json');p(f'量測：{at("work")}，Node 26.15.1，5,000 個 Session。「舊→新」的舊值是登記檔現值。\n')
p('### 1a 這次改變的案例');p('| 案例 | 舊→新 | 原因｜分類 |');p('|---|---|---|')
for c,ch in A: 
    r=reason(c).replace('｜','；',0); p(f"| {c} | {'；'.join(ch)} | {r.replace('｜',' — ')} |")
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
p('\n## 2. packages/storage/bench/scale-derived-storage.json');p(f'量測：{at("scale")}。單位位元組。基準 0 項過期。整體 ±數頁，原因是新資料表與編號順序改變後索引分頁不同（推論）。分類：必要（變大的屬放寬）。\n');p('| 級 | 名稱 | 舊→新 | 差 |');p('|---|---|---|---|')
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
o.insert(0,open(HERE+'head.md').read().replace('@SHA@',state['last']));p(open(HERE+'tail.md').read().replace('@EQ@',at('eq')).replace('@BYTES@',f"{int(state['bytesNow']):,}").replace('@ROOM@',f"{int(state['room']):,}"))
open(S+'register-draft.md','w').write('\n'.join(o))

known=(r'FAIL (regression|stale record): .*: \w+ \S+ against the ledger',r'FAIL derived storage at',r'FAIL no (work|scale) scenario reaches',r'FAIL reached by (work|scale)')
for f in ('work.log','scale.log'):
    for l in open(S+f):
        if l.startswith('FAIL') and not any(re.match(k,l) for k in known): print('UNLISTED',f,l.strip()[:300])
for c,_ in A:
    if reason(c) is G or reason(c)==G: print('NO REASON',c)
