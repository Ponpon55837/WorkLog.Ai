// 合成資料：把定案檔 window.DATA 的內容灌進成品。用法：
//   WORK_INTELLIGENCE_E2E_DB=<db> node seed.mjs <定案 workbench.html> <成品網址> <輸出 ids.json>
// 工作、專案、決策確認、報告整理走 REST；知識、知識頁、候選沒有 REST 寫入路由，照 tests/e2e/agreed-screens.spec.ts 走儲存層。
import { readFileSync, writeFileSync, mkdirSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import vm from "node:vm";
const REPO = "/home/user/WorkLog.Ai";
const { WorkIntelligenceStore } = await import(`${REPO}/packages/storage/dist/index.js`);
const [agreedFile, base, out] = process.argv.slice(2);
const html = readFileSync(agreedFile, "utf8");
const source = html.slice(html.indexOf("window.DATA = {"), html.indexOf("</script>", html.indexOf("window.DATA = {")));
const sandbox = { window: {} };
vm.runInNewContext(source, sandbox);
const DATA = sandbox.window.DATA;
const TZ = "+08:00"; // 定案的時間沒有時區；伺服器與瀏覽器都設 Asia/Taipei
const call = async (method, path, data) => {
  const response = await fetch(base + path, { method, headers: { "content-type": "application/json" }, body: data ? JSON.stringify(data) : undefined });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} ${response.status} ${text.slice(0, 400)}`);
  return text ? JSON.parse(text) : null;
};
const parent = mkdtempSync(join(tmpdir(), "agreed-fictional-"));
const projects = {};
const skipped = [];
for (const p of DATA.projects) {
  const root = join(parent, p.path);
  mkdirSync(root);
  const { id } = await call("POST", "/api/projects", { name: p.name, rootPath: root });
  await call("PATCH", `/api/projects/${id}`, { status: "tracked", ...(p.id === "shop" ? { repositoryUrl: "https://git.example.com/bay-books" } : {}) });
  projects[p.id] = { id, root, name: p.name };
}
const origin = { "Agent 自主決定": "agent_autonomous", "使用者要求": "user_requested", "Agent 建議": "agent_autonomous" };
const sessions = {};
// 由舊到新，接著前一筆的才有上一筆可指
for (const s of [...DATA.sessions].reverse()) {
  const p = projects[s.project];
  const partial = s.verify === "partial";
  const end = new Date(`${s.at}:00${TZ}`);
  const saved = await call("POST", "/api/work/finalize", {
    projectRoot: p.root,
    idempotencyKey: `agreed-${s.id}`,
    title: s.title,
    summary: s.summary,
    startedAt: new Date(end.getTime() - s.minutes * 60_000).toISOString(),
    completedAt: end.toISOString(),
    changedFiles: s.files,
    verification: {
      status: partial ? "passed" : s.verify,
      ...(s.checks.length ? { summary: s.checks.join("；") } : {}),
      ...(s.gaps.length && (partial || s.verify === "failed" || s.verify === "passed") ? { gaps: s.gaps } : {}),
    },
    workSummary: {
      outcomes: s.done,
      scope: [],
      // 決策的「理由」沒有欄位可放（輸入只收 text 與 origin）
      decisions: s.decisions.map((d, i) => ({ text: s.id === "s1" && i === 0 ? DATA.attention[0].title : d.text, origin: origin[d.origin] ?? "agent_autonomous" })),
      verification: s.checks,
      nextSteps: s.next,
    },
    ...(s.id === "s1" ? { git: { branch: "feature/login-code" } } : {}),
    externalSessionId: `agreed-${s.id}`,
    // 定案的 related：接著哪一筆（關聯頁的脈絡靠這個連起來）
    ...(sessions[s.related?.[0]] ? { parentSessionId: sessions[s.related[0]] } : {}),
  });
  sessions[s.id] = saved.session.id;
}
// 定案裡「已確認」的決策：走審核路由確認
const pending = await call("GET", "/api/session-decisions?limit=100");
const confirmedTexts = new Set(DATA.sessions.flatMap((s) => s.decisions.filter((d) => d.status === "已確認").map((d) => d.text)));
for (const d of pending?.items ?? []) {
  if (!confirmedTexts.has(d.text)) continue;
  const root = Object.values(projects).find((p) => p.id === d.projectId)?.root;
  await call("PATCH", `/api/session-decisions/${d.id}/review`, { decisionId: d.id, projectRoot: root, reviewStatus: "confirmed" }).catch((e) => skipped.push(`確認決策「${d.text}」：${e.message.slice(0, 160)}`));
}
const store = new WorkIntelligenceStore(process.env.WORK_INTELLIGENCE_E2E_DB, { backup: { directory: `${process.env.WORK_INTELLIGENCE_E2E_DB}-agent-backups` } });
const kind = { 決策: "decision", 慣例: "pattern", 事實: "pattern", 注意: "gotcha" }; // 成品沒有「事實」
const knowledge = {};
for (const k of DATA.knowledge) {
  const result = store.recordKnowledge({
    projectRoot: projects[k.project].root,
    idempotencyKey: `agreed-${k.id}`,
    kind: kind[k.kind],
    title: k.title,
    body: k.body,
    sessionId: sessions[k.sources[0]],
    appliesTo: k.applies,
    ...(k.id === "k1" ? { tags: ["登入", "信件"] } : {}),
  });
  knowledge[k.id] = result.knowledge?.id ?? result.id ?? null;
}
const slugs = { p1: "login-account", p2: "checkout-shipping", p3: "time-zones", p4: "sync-integrity" };
const wait = () => { for (const start = Date.now(); Date.now() === start;); };
for (const page of DATA.pages) {
  const root = projects[page.project].root;
  const slug = slugs[page.id];
  store.requestKnowledgePageUpdate({ projectRoot: root, slug, title: page.title, question: `${page.title}？` });
  wait();
  const context = store.getKnowledgePageContext({ projectRoot: root, slug });
  if (context.outcome !== "knowledge_page_context") { skipped.push(`知識頁 ${page.title}：${context.outcome}`); continue; }
  store.saveKnowledgePage({
    projectRoot: root, slug, idempotencyKey: `agreed-${page.id}`, reviewToken: context.reviewToken,
    sections: page.sections.map((section) => ({ heading: section.heading, content: section.text, sourceSessionIds: section.sources.map((id) => sessions[id]) })),
  });
}
// 知識候選 a3
const candidate = DATA.attention.find((a) => a.kind === "candidate");
store.requestKnowledgeCandidates(projects[candidate.project].root);
const context = store.getKnowledgeCandidateContext({ projectRoot: projects[candidate.project].root });
if (context.outcome === "knowledge_candidate_context")
  store.submitKnowledgeCandidates({ requestId: context.request.id, candidates: [{ sourceSessionId: sessions[candidate.session], kind: "decision", title: candidate.title, body: "先用事件所在地的時間展開每一次，再換算。", rationale: candidate.why }] });
else skipped.push(`知識候選：${context.outcome}`);
store.close();
// 週報整理（報告頁）
try {
  const requested = await call("POST", "/api/reports/synthesis-requests", { period: "week", date: DATA.now.slice(0, 10) });
  await call("GET", `/api/reports/synthesis-requests/${requested.request.id}/context`);
  const S = (...ids) => ids.map((id) => sessions[id]);
  await call("POST", "/api/reports/summaries", {
    requestId: requested.request.id,
    title: "登入和結帳完成了，購物車合併先不上線",
    executiveSummary: "書店的登入改用信箱驗證碼，結帳頁不再等運費。購物車合併在兩個分頁同時操作時會重複加一次，測試沒過，這版先不上線。",
    themes: [],
    highlights: [{ title: "已經可以用的", detail: "驗證碼登入、結帳頁先顯示金額、重複事件換季不再偏移、同步中斷後接續。", sourceSessionIds: S("s1", "s4", "s3", "s2") }],
    verification: [],
    risks: [{ title: "還不能放心的", detail: "購物車合併測試失敗。驗證碼登入還沒在 iPhone 實機上試過。", sourceSessionIds: S("s5", "s1") }],
    decisions: [{ title: "決定了什麼", detail: "重複規則以當地時間為準。認不得的時區請使用者選，不猜。", sourceSessionIds: S("s3", "s7") }],
    nextSteps: [{ title: "接下來", detail: "解決兩個分頁重複加一次，再決定用哪一家金流。", sourceSessionIds: S("s5", "s8") }],
    sourceSessionIds: S("s1", "s2", "s3", "s4", "s5", "s6", "s7", "s8"),
    generatedByAgent: "claude",
    promptVersion: "agreed-v1",
  });
} catch (error) { skipped.push(`報告整理：${error.message.slice(0, 300)}`); }
skipped.push("潮汐命令列在定案是「已暫停」：暫停後它的工作、知識、知識頁在今天／知識／知識頁清單都不列，所以維持記錄中");
writeFileSync(out, JSON.stringify({ projects, sessions, knowledge, skipped }, null, 1));
console.log("skipped:", skipped);
