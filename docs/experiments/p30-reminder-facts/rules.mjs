// What the decided formula answers differently from the truth, the two changes that would close that, and the wrong
// versions that must each turn a cell red.
import { RULES } from "./facts.mjs";

const newest = (list) => list.at(-1) ?? null;
const content = (row) => [row.title, row.body, JSON.parse(row.applies_to_json)];

/** The cells where the decided formula and the truth differ, for the main session to rule on. */
export const DISPUTED = [
  "較舊、相關的紀錄後來才匯入／Knowledge 可能過時",
  "Agent 讀完不相干的新紀錄並標記／知識頁 來源要核對",
  "改標題／Knowledge 需要複查",
  "改適用範圍／Knowledge 需要複查",
];

const REVIEW_CONTENT = { reviewContent: content };
const HIT_SET = { hits: (hits) => hits };
const NO_POSITION = { pagePosition: () => null };
export const VARIANTS = {
  "需要複查也收內容版本": REVIEW_CONTENT,
  "可能過時收命中紀錄的集合": HIT_SET,
  "知識頁不收位置": NO_POSITION,
  "三個都改": { ...REVIEW_CONTENT, ...HIT_SET, ...NO_POSITION },
};

export const WRONG = {
  "收專案整體的比例（#725 的原因）": { staleExtra: ({ fingerprint }) => fingerprint[2].appliesToBreadth },
  "收過時的細分原因（寬範圍或一般）": { staleExtra: ({ fingerprint }) => fingerprint[2].reason },
  "收整列的更新時間": { knowledgeContent: (row) => [...content(row), row.updated_at] },
  "收請求當下的時間": { now: () => Date.now() },
  "收命中紀錄的標題": { staleExtra: ({ fingerprint }) => fingerprint[2].sessionTitle },
  "命中只收最舊一筆": { hits: (hits) => hits[0] ?? null },
  "內容版本漏掉標題": { knowledgeContent: (row) => content(row).slice(1) },
  "內容版本漏掉適用範圍": { knowledgeContent: (row) => content(row).slice(0, 2) },
  "衝突只收最新一次": { conflicts: () => null },
  "無法判定的當成相關": {
    staleExtra: (pointer, unknown) => unknown,
    pageWaiting: ({ related, undetermined }) => [related.length + undetermined.length, newest(related)],
  },
  "無法判定的不說": { undetermined: () => 0 },
  "知識頁收全部等待的紀錄": {
    pageWaiting: ({ related, undetermined, unrelated }) => [related.length + undetermined.length + unrelated.length],
  },
  "知識頁只收相關的最新一筆、不收筆數": { pageWaiting: ({ related }) => newest(related) },
  "知識頁收本機收到序號": {
    pagePosition: (read, db) => [
      RULES.pagePosition(read),
      db.prepare("SELECT MAX(receipt_revision) AS last FROM sessions").get().last,
    ],
  },
};
