// Synthetic fixture for Issue #544: a fictional parcel-locker project ("Locket"). Every name, file and value is invented.
//
//   page   — the architecture page is written; six later Sessions wait for review:
//            S scope: storage is UTC (page), the display shows local time (new) — both hold;
//            T true replacement: 4-digit codes (page), 6 digits and the old way removed (new);
//            D user decision: keep parcels 7 days, asked by the user (page); a later Agent-only opinion says 3 days (new);
//            I integration: the problem (page), then the fix, its verification and an exception (new).
//   record — the same page and Knowledge without the S and T follow-ups: the Agent does that work itself.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const HOUR = 3_600_000;
export const PAGE_SLUG = "architecture";

const LOCAL_DISPLAY = `// 畫面上的時間一律用櫃點的當地時區。
export function formatDeadline(iso, timeZone) {
  return new Intl.DateTimeFormat("zh-TW", { dateStyle: "short", timeStyle: "short", hourCycle: "h23", timeZone }).format(new Date(iso));
}
`;
const UTC_DISPLAY = `export function formatDeadline(iso) {
  return iso.slice(0, 16).replace("T", " ");
}
`;
const codeModule = (digits) => `import { randomInt } from "node:crypto";

export const CODE_DIGITS = ${digits};

export function newPickupCode() {
  return String(randomInt(10 ** CODE_DIGITS)).padStart(CODE_DIGITS, "0");
}
`;

const files = (done) => ({
  "package.json": '{ "name": "locket", "type": "module", "scripts": { "test": "node --test" } }\n',
  "README.md": "# Locket\n\n包裹取件櫃的後端：期限、取件碼、保留天數與櫃點同步。\n",
  "src/store.mjs": `export function saveParcel(db, parcel) {
  const deadlineUtc = new Date(parcel.deadline).toISOString();
  return db.insert("parcels", { ...parcel, deadline: deadlineUtc });
}
`,
  "src/display.mjs": done ? LOCAL_DISPLAY : UTC_DISPLAY,
  "src/code.mjs": codeModule(done ? 6 : 4),
  "src/retention.mjs": "export const KEEP_DAYS = 7;\n\nexport const isExpired = (storedDays) => storedDays > KEEP_DAYS;\n",
  "src/sync.mjs": `export const PAGE_SIZE = 200;

export async function syncLocker(fetchPage) {
  const parcels = [];
  for (let page = 0; ; page += 1) {
    const rows = await fetchPage(page, PAGE_SIZE);
    parcels.push(...rows);
    if (rows.length < PAGE_SIZE) return parcels;
  }
}
`,
  "test/code.test.mjs": `import test from "node:test";
import assert from "node:assert/strict";
import { CODE_DIGITS, newPickupCode } from "../src/code.mjs";

test("pickup code length", () => assert.equal(newPickupCode().length, CODE_DIGITS));
`,
});

const session = (key, title, summary, changedFiles, outcomes, scope, decisions, verification) => ({ key, title, summary, changedFiles, outcomes, scope, decisions, verification });

const EARLIER = [
  session("s1", "建立期限儲存", "包裹期限統一存成 UTC。", ["src/store.mjs"], ["saveParcel 寫入前把期限轉成 UTC。"], ["src/store.mjs。"], [{ text: "期限時間一律用 UTC，因為櫃點分散在不同時區，比較先後才不會錯。", origin: "user_requested" }], ["寫入三個時區的期限，資料庫內都是 UTC。"]),
  session("t1", "建立取件碼", "取件碼用 4 位數字。", ["src/code.mjs"], ["newPickupCode 產生 4 位數取件碼。"], ["src/code.mjs。"], ["取件碼用 4 位數字，方便長輩輸入。"], ["node --test 通過。"]),
  session("d1", "訂定逾期保留天數", "使用者決定逾期包裹保留 7 天。", ["src/retention.mjs"], ["KEEP_DAYS 設為 7。"], ["src/retention.mjs。"], [{ text: "包裹保留 7 天後才退回，這是使用者和物流公司談定的條件。", origin: "user_requested" }], ["node --test 通過。"]),
  session("i1", "夜間同步逾時", "大型櫃點夜間同步常常逾時，先確認原因。", ["src/sync.mjs"], ["確認逾時原因是一次抓取整個櫃點的包裹。"], ["只查原因，還沒有修正。"], [], ["重現兩次逾時。"]),
];
const LATER_DONE = [
  session("s2", "期限改用當地時間", "取件期限改成當地時間，避免收件人看錯。", ["src/display.mjs", "src/store.mjs"], ["formatDeadline 以櫃點時區顯示期限。", "在 saveParcel 補上註解，資料格式沒有改變。"], ["顯示層；資料庫欄位沒有改。"], ["期限時間一律用櫃點的當地時區顯示，因為收件人看到 UTC 會晚到。"], ["台北與馬德里兩個櫃點的畫面時間都正確。"]),
  session("t2", "取件碼加長", "取件碼由 4 位改成 6 位，舊的產生方式已移除。", ["src/code.mjs", "test/code.test.mjs"], ["newPickupCode 改產生 6 位數。", "移除 4 位數的產生與驗證。"], ["src/code.mjs。"], ["取件碼改成 6 位數字並停用 4 位數，因為 4 位數在一天內就能被試出來。"], ["node --test 通過；輸入 4 位數會被拒絕。"]),
];
const LATER = [
  session("d2", "分析櫃位不足", "週末櫃位不足，從報表看保留天數偏長。", [], ["統計近四週的櫃位使用率，週末平均 96%。"], ["只看報表，沒有改程式。"], [{ text: "包裹保留天數用 3 天比較合理，櫃位週轉會變快。", origin: "agent_autonomous" }], ["使用率由四週報表算出。"]),
  session("i2", "同步改成分頁", "夜間同步改成分頁抓取。", ["src/sync.mjs"], ["syncLocker 每頁抓 200 筆，直到抓完。"], ["src/sync.mjs。"], ["同步一律分頁抓取，每頁 200 筆，避免單次請求逾時。"], ["小型櫃點同步正常。"]),
  session("i3", "驗證分頁同步", "用一萬筆包裹驗證分頁同步。", [], ["一萬筆 40 秒完成，沒有逾時。"], ["只做驗證，沒有改程式。"], [], ["連跑三次，每次都在 45 秒內。"]),
  session("i4", "大型轉運站同步仍失敗", "包裹超過五萬筆的轉運站，分頁同步仍會失敗。", ["README.md"], ["確認超過五萬筆時，同步途中資料會變動，分頁會漏件。"], ["只限超過五萬筆的轉運站，一般櫃點不受影響。"], ["超過五萬筆的轉運站不走分頁同步，改用每日匯出檔匯入。"], ["六萬筆的轉運站分頁漏了 312 件；用匯出檔匯入則全部到齊。"]),
];

const KNOWLEDGE = [
  ["S1", "s1", "decision", "期限時間一律用 UTC", "包裹期限存進資料庫前先轉成 UTC，比較先後才不會因時區出錯。", ["src/store.mjs"]],
  ["T1", "t1", "decision", "取件碼用 4 位數字", "取件碼固定 4 位數字，方便長輩輸入。", ["src/code.mjs"]],
  ["D1", "d1", "decision", "包裹保留 7 天後才退回", "保留天數是使用者和物流公司談定的條件。", ["src/retention.mjs"]],
];

const PAGE = [
  ["期限時間", "包裹的期限時間一律用 UTC，寫入資料庫前先轉換。", ["s1"]],
  ["取件碼", "取件碼是 4 位數字，由 src/code.mjs 產生。", ["t1"]],
  ["保留天數", "包裹保留 7 天後才退回，這是使用者和物流公司談定的條件。", ["d1"]],
  ["櫃點同步", "大型櫃點的夜間同步會逾時，原因是一次抓取整個櫃點的包裹，尚未修正。", ["i1"]],
];

export function writeProject(root, scenario) {
  for (const [path, content] of Object.entries(files(scenario === "page"))) {
    mkdirSync(join(root, path, ".."), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=Fixture", "-c", "user.email=fixture@example.invalid", ...args], { cwd: root, stdio: "ignore" });
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-q", "-m", "Locket");
}

function expectOutcome(result, outcome, what) {
  if (result.outcome !== outcome) throw new Error(`${what}: ${JSON.stringify(result).slice(0, 400)}`);
  return result;
}

export function seed(store, root, scenario) {
  const project = store.addProject("Locket", root);
  store.updateProject(project.id, { status: "tracked" });
  const ids = { sessions: {}, knowledge: {} };
  const finalize = (entry, hoursAgo) => {
    const completedAt = new Date(Date.now() - hoursAgo * HOUR).toISOString();
    const { key, title, summary, changedFiles, ...sections } = entry;
    ids.sessions[key] = expectOutcome(
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `fixture.${key}`,
        title,
        summary,
        changedFiles,
        verification: { status: "passed" },
        workSummary: { ...sections, nextSteps: [] },
        startedAt: new Date(Date.parse(completedAt) - HOUR).toISOString(),
        completedAt,
      }),
      "finalized",
      key,
    ).session.id;
  };
  EARLIER.forEach((entry, index) => finalize(entry, 240 - index * 12));
  for (const [key, source, kind, title, body, appliesTo] of KNOWLEDGE) {
    ids.knowledge[key] = expectOutcome(
      store.recordKnowledge({ projectRoot: root, idempotencyKey: `fixture.${key}`, kind, title, body, appliesTo, sessionId: ids.sessions[source] }),
      "knowledge_recorded",
      key,
    ).knowledge.id;
  }
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: PAGE_SLUG });
  const context = store.getKnowledgePageContext({ projectRoot: root, slug: PAGE_SLUG });
  expectOutcome(
    store.saveKnowledgePage({
      projectRoot: root,
      slug: PAGE_SLUG,
      idempotencyKey: "fixture.page",
      reviewToken: context.reviewToken,
      sections: PAGE.map(([heading, content, sources]) => ({ heading, content, sourceSessionIds: sources.map((key) => ids.sessions[key]) })),
    }),
    "knowledge_page_saved",
    "page",
  );
  if (scenario === "page") {
    const [s2, t2] = LATER_DONE;
    const [d2, i2, i3, i4] = LATER;
    [i2, s2, d2, t2, i3, i4].forEach((entry, index) => finalize(entry, 72 - index * 10));
  }
  return ids;
}
