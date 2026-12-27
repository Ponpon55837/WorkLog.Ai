import { createHash } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { mock } from "node:test";

/** Every project of the synthetic world, and how many records it holds. */
export const PROJECTS = {
  billing: { name: "帳務後台", sessions: 137 },
  members: { name: "會員服務", sessions: 2431 },
  reports: { name: "報表平台", knowledge: 137 },
  support: { name: "客服工具", knowledge: 45 },
};

/** The Sessions of `billing` completed in November 2026. */
export const NOVEMBER_SESSIONS = 84;
/** The one Session of `members` that question 4 looks for. */
export const NEEDLE = { index: 700, title: "會員匯出檔加上 BOM", date: "2025-03-08" };

const DAY = 86_400_000;
const AREAS = [
  "登入頁",
  "權限檢查",
  "通知信",
  "搜尋列",
  "排程工作",
  "檔案上傳",
  "設定頁",
  "列印版面",
  "付款回呼",
  "快取層",
];
const ACTIONS = [
  "修正逾時處理",
  "補上錯誤訊息",
  "拆分過長的函式",
  "調整欄位順序",
  "移除舊的相容路徑",
  "改用共用元件",
  "加上重試",
];
const EFFECTS = ["使用者不再看到空白畫面", "失敗時會留下可查的紀錄", "同一段邏輯只剩一份", "慢的時候也會回應"];
const KINDS = ["decision", "pattern", "gotcha", "procedure"];

const pick = (list, index) => list[index % list.length];
const topic = (index) => `${pick(AREAS, index)}${pick(ACTIONS, Math.floor(index / AREAS.length) + index)}`;
/** A ticket number that says nothing about how many records there are, as a counter in the texts would. */
const ticketOf = (key) => createHash("sha256").update(key).digest("hex").slice(0, 8);
const summaryOf = (index) =>
  `${topic(index)}，${pick(EFFECTS, index * 3 + 1)}；相關測試已更新，行為在測試環境確認過一次（工單 ${ticketOf(`summary-${index}`)}）。`;

/** Noon on the day of `billing`'s Session `index`: 30 in October, then November's, then December's. */
function billingInstant(index) {
  const months = [
    [Date.UTC(2026, 9, 1, 1), 30, 31],
    [Date.UTC(2026, 10, 1, 1), NOVEMBER_SESSIONS, 30],
    [Date.UTC(2026, 11, 1, 1), PROJECTS.billing.sessions - 30 - NOVEMBER_SESSIONS, 20],
  ];
  let place = index;
  for (const [start, count, days] of months) {
    if (place < count) return start + Math.floor((place * (days - 1) * DAY) / count);
    place -= count;
  }
  throw new Error(`billing has no Session ${index}.`);
}

/** Three Sessions a day, 2024-07 to 2026-10, the needle on NEEDLE.date. */
const membersInstant = (index) =>
  Date.UTC(2025, 2, 8, 2) + (Math.floor(index / 3) - Math.floor(NEEDLE.index / 3)) * DAY + (index % 3) * 4 * 3_600_000;

function sessionOf(project, index) {
  const needle = project === "members" && index === NEEDLE.index;
  return {
    title: needle ? NEEDLE.title : topic(index),
    summary: needle ? "試算表開啟會員匯出檔時中文會變亂碼，匯出時在檔頭加上 BOM 後正常。" : summaryOf(index),
    changedFiles: [`src/module-${index % 40}.ts`],
    verification: { status: index % 31 === 7 ? "failed" : "passed" },
  };
}

function seedSessions(store, project, projectRoot) {
  const instantOf = project === "billing" ? billingInstant : membersInstant;
  for (let index = 0; index < PROJECTS[project].sessions; index += 1) {
    const now = instantOf(index);
    mock.timers.setTime(now);
    const saved = store.finalizeSession({
      projectRoot,
      idempotencyKey: ticketOf(`${project}-${index}`),
      completedAt: new Date(now).toISOString(),
      ...sessionOf(project, index),
    });
    if (saved.outcome !== "finalized") throw new Error(`${project} ${index}: ${saved.outcome}`);
  }
}

function seedKnowledge(store, project, projectRoot) {
  for (let index = 0; index < PROJECTS[project].knowledge; index += 1) {
    mock.timers.setTime(Date.UTC(2026, 5, 1, 3) + index * DAY);
    const saved = store.recordKnowledge({
      projectRoot,
      idempotencyKey: ticketOf(`${project}-${index}`),
      kind: pick(KINDS, index),
      title: `${topic(index)}時的注意事項`,
      body: summaryOf(index),
      tags: [pick(AREAS, index)],
      references: [],
      appliesTo: [],
    });
    if (saved.outcome !== "knowledge_recorded") throw new Error(`${project} ${index}: ${saved.outcome}`);
  }
}

export const projectRootOf = (worldRoot, project) => join(worldRoot, "projects", project);

/** Fills an empty store. The clock is moved to each record's own time, so a record reads as saved when its work ended. */
export function seedWorld(store, worldRoot) {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2024, 0, 1) });
  try {
    for (const [project, { name, sessions, knowledge }] of Object.entries(PROJECTS)) {
      const projectRoot = projectRootOf(worldRoot, project);
      mkdirSync(projectRoot, { recursive: true });
      const { id } = store.addProject(name, projectRoot);
      store.updateProject(id, { status: "tracked" });
      if (sessions) seedSessions(store, project, projectRoot);
      if (knowledge) seedKnowledge(store, project, projectRoot);
    }
  } finally {
    mock.timers.reset();
  }
}
