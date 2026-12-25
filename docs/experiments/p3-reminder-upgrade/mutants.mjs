// The wrong versions. Each replaces text in the patched product's built files as they load (world.mjs), so what turns
// red is the real store and not a copy of its rule.
const facts = "attention-facts.js";
const service = "attention-service.js";
const pages = "knowledge-page-service.js";
const knowledge = "knowledge-service.js";
const conversion = "stored-time-hashes.js";
const EVERY = "return facts.related.every((record) => records.has(recordDigest(record)));";
const one = (why, file, from, to) => ({ why, edits: [{ file, from, to }] });

export const MUTANTS = {
  "exact-set": one(
    "集合要完全相同：作廢後集合變小也重新出現",
    facts,
    EVERY,
    "return new Set(facts.related).size === records.size && facts.related.every((record) => records.has(recordDigest(record)));",
  ),
  "ignores-new-records": one("不看相關紀錄", facts, EVERY, "return true;"),
  "count-only": one("只比筆數", facts, EVERY, "return new Set(facts.related).size <= records.size;"),
  "any-overlap": one(
    "有一筆看過就算看過",
    facts,
    EVERY,
    "return facts.related.length === 0 || facts.related.some((record) => records.has(recordDigest(record)));",
  ),
  "ignores-own": one(
    "不看提醒自己的內容",
    facts,
    "if (!seen.startsWith(`${SEEN_PREFIX}${ownDigest(facts)}:`))",
    "if (!seen.startsWith(SEEN_PREFIX))",
  ),
  "max-id-only": one(
    "未結項與補資料只記最大的 ID",
    service,
    "related: JSON.parse(row.source_ids) }",
    "related: [JSON.parse(row.source_ids).sort().at(-1)] }",
  ),
  "time-in-facts": one(
    "把時間算進辨識值",
    service,
    "return { own: [], related: JSON.parse(row.source_ids) };",
    "return { own: [row.updated_at], related: JSON.parse(row.source_ids) };",
  ),
  "project-count": one(
    "知識頁把全專案的無法判定筆數算進去",
    pages,
    "own: [page.title, page.question,",
    "own: [page.newSessionCount, page.title, page.question,",
  ),
  "undetermined-is-news": one(
    "無法判定的也算相關",
    "knowledge-page-waiting.js",
    'if (evidence === "full") {',
    'for (const index of from(this.unknown, start)) add(index);\n        if (evidence === "full") {',
  ),
  "breadth-in-facts": one(
    "Knowledge 把全專案的佔比算進去",
    knowledge,
    "own: [item.title,",
    "own: [item.possiblyStale?.appliesToBreadth, item.title,",
  ),
  "reason-in-facts": one(
    "Knowledge 把提醒原因當成事實",
    knowledge,
    "own: [item.title,",
    "own: [Boolean(item.review), item.title,",
  ),
  "snooze-never-ends": one("延後到期不失效", service, 'Date.parse(stored.snoozed_until ?? "") > currentTime', "true"),
  "upgrade-forgets": one(
    "升級不換算",
    conversion,
    "const keys = current;\n        if (keys.size === 0)",
    "const keys = current;\n        if (keys.size >= 0)",
  ),
  "upgrade-keeps-all": one(
    "升級把早已失效的隱藏也換成新值",
    conversion,
    "legacyChoices(db).filter(({ id }) => keys.has(id))",
    "legacyChoices(db)",
  ),
  "old-value-is-seen": one(
    "沒有新前綴的舊值也算看過",
    facts,
    "if (!seen.startsWith(`${SEEN_PREFIX}${ownDigest(facts)}:`))",
    "if (!seen.startsWith(SEEN_PREFIX))\n        return true;\n    if (!seen.startsWith(`${SEEN_PREFIX}${ownDigest(facts)}:`))",
  ),
  "import-splits-pair": one(
    "匯入只留本機狀態，辨識值取檔案的",
    "project-data-transfer.js",
    'attention_preferences: ["source_revision", "state", "snoozed_until"]',
    'attention_preferences: ["state", "snoozed_until"]',
  ),
  "upgrade-skips-paused": one(
    "升級略過暫停中的專案",
    conversion,
    "WHERE state <> 'visible' AND kind <> 'cleanup'",
    "WHERE project_id IN (SELECT id FROM projects WHERE status = 'tracked') AND state <> 'visible' AND kind <> 'cleanup'",
  ),
};
