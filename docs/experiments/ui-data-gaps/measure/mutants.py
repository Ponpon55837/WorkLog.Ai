# Breaks one line at a time and runs the test that must notice. Run at the repository root with q1 to q5 applied:
#   python3 docs/experiments/ui-data-gaps/measure/mutants.py
import re, subprocess

H = "packages/storage/src/hotspot-repository.ts"
T = "packages/storage/src/session-threads.ts"
R = "packages/storage/src/query/thread-reads.ts"
TL = "packages/storage/src/timeline-repository.ts"
hv = "tests/storage/hotspot-verification.test.ts"
tg = "tests/storage/thread-gaps.test.ts"
a = "tests/storage/ui-inbox-composition.test.ts"
b = "tests/storage/ui-decision-to-knowledge.test.ts"
c = "tests/storage/ui-trend-periods.test.ts"
RUN = ["npx", "vitest", "run", "--root", ".", "--config", "packages/storage/vitest.config.ts"]
MUTANTS = [
("q4 缺口不分開（partial 當 passed）",H,"WHEN 'partial' THEN 1 << ${TALLY_BITS}","WHEN 'partial' THEN 1",hv),
("q4 拆數字取錯位置",H,"passedCount: count(0n), partialCount: count(1n)","passedCount: count(1n), partialCount: count(0n)",hv),
("q4 沒執行不計",H,"notRunCount: count(2n)","notRunCount: 0",'tests/storage/hotspot-projection.test.ts'),
("q4 搜尋不轉小寫",H,'pathKey(options.q.replace(/\\\\/g, "/"))','options.q.replace(/\\\\/g, "/")',hv),
("q4 搜尋不換反斜線",H,'pathKey(options.q.replace(/\\\\/g, "/"))','pathKey(options.q)',hv),
("q4 搜尋用 LIKE（% 與 _ 變萬用字元）",H,"instr(${key}, ?) > 0","${key} LIKE '%' || ? || '%'",hv),
("q4 REST 不要求 from",'packages/schema/src/index.ts',"value.q === undefined || value.from !== undefined","true",hv),
("q4 變更不比改名前的名字",H,'movedAway = "renamed"','movedAway = undefined',hv),
("q4 變更不先比同一個拼法",H,"if (ends.to === path && status) return status;","",hv),
("q4 太長的清單也讀",H,"const CHANGES_BYTES = 65_536;","const CHANGES_BYTES = 65_536_000;",hv),
("q4 每筆不標部分驗證",H,"...(partial ? { partiallyVerified: true } : {}),","",hv),
("q4 每個路徑各算一次驗證（拿掉 LIMIT -1）",H,"LIMIT -1","",'tests/storage/hotspot-projection.test.ts'),
("q5 每一筆的缺口都列",T,"place === 0));","true));",tg),
("q5 不列缺口",T,"isLatest ? facts.latestGaps : []","[]",tg),
("q5 缺口取自最舊一筆",T,"visible.at(-1)?.id : undefined","visible.at(0)?.id : undefined",tg),
("q5 沒讀完也列缺口",T,"explored.complete ? visible.at(-1)?.id : undefined","visible.at(-1)?.id",tg),
("q5 每一筆的缺口都讀出來",R,"WHEN s.id = ? AND json_valid","WHEN ?1 IS NOT s.id AND json_valid",tg),
("q5 成員列不標部分驗證",T,'{ verificationStatus: "passed", partiallyVerified: true }','{ verificationStatus: "passed" }',tg),
("q1 今天數字不減已延後",a," - attention.suppressedCount + waiting"," + waiting",a),
("q1 今天數字不加候選",a," - attention.suppressedCount + waiting"," - attention.suppressedCount",a),
("q1 待確認不加候選",a,"decisions + stale + waiting","decisions + stale",a),
("q1 候選排在最後而非決策的位置",a,'(row.source === "candidate" ? PLACE.pending','(row.source === "candidate" ? 9',a),
("q2 用清單的標題當內文（被截斷）",b,"const whole = store.getSessionDetail(item.sessionId!)!.decisions!.find(({ id }) => id === item.sourceId)!.text;","const whole = item.title;",b),
("q2 不帶來源工作",b,"      sessionId: item.sessionId!,\n","",b),
("q2 每次按都換 key",b,'key = "form-1"','key = `form-${Math.random()}`',b),
("q2 不標記為已升級",b,'reviewStatus: "promoted"','reviewStatus: "accepted"',b),
("q3 通過不扣掉有缺口的",c,"day.passed - day.partial","day.passed",c),
("q3 沒驗證不扣失敗",c,"day.sessions - day.passed - day.failed","day.sessions - day.passed",c),
("q3 期間少一天",c,"dayOf(starts(6 - place) - DAY)","dayOf(starts(6 - place) - 2 * DAY)",c),
("q3 產品：timeline 不排除作廢",TL,"s.voided_at IS NULL","1",c),
]
survived = 0
for name, file, old, new, test in MUTANTS:
    source = open(file).read()
    assert old in source, name
    try:
        open(file, "w").write(source.replace(old, new))
        output = subprocess.run(RUN + [test], capture_output=True, text=True, timeout=90).stdout
    finally:
        open(file, "w").write(source)
    failed = re.findall(r"^\s+× (.*?)(?: \d+ms)?$", output, re.M)
    survived += not failed
    print("紅" if failed else "沒變紅", name, len(failed), (failed or ["-"])[0], sep=" | ", flush=True)
raise SystemExit(survived)
