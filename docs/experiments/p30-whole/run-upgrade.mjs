// node run-upgrade.mjs [count=1000]: the same database before and after the upgrade, every answer compared.
import process from "node:process";
import { performance } from "node:perf_hooks";
import { build, fork, start, whole } from "./fixture.mjs";
import { wired } from "./copy.mjs";
import { tick } from "./machine.mjs";

const count = Number(process.argv[2] ?? 1000);
const m = build(count);

const answers = (x) =>
  new Map(
    m.rules.map((id) => {
      const { knowledge } = x.store.getKnowledgeHistory({ projectRoot: x.root, knowledgeId: id, view: "current" });
      const counts = knowledge.evidence ?? {};
      return [id, { review: Boolean(knowledge.review), at: knowledge.lastConfirmedAt ?? null, by: knowledge.lastConfirmedSessionId ?? null, counts: JSON.stringify(counts) }];
    }),
  );
const reminders = (x, view) => {
  const items = new Map();
  for (let page = 1; ; page += 1) {
    const got = x.store.getAttention({ projectId: x.projectId, kind: "knowledge", view, pageSize: 50, page });
    const size = items.size;
    for (const item of got.items) items.set(item.sourceId, item);
    if (items.size === size) return [...items.values()];
  }
};
const hide = reminders(m).filter((_, n) => n % 2 === 0);
for (const { sourceId, sourceRevision, preference } of hide) {
  tick();
  m.store.updateAttentionPreference({ projectId: m.projectId, kind: "knowledge", sourceId, sourceRevision, expectedRevision: preference.revision, action: "hide" });
}
const before = answers(m);
const old = { shown: reminders(m), hidden: reminders(m, "suppressed") };

const opened = performance.now();
const upgraded = fork(m, whole);
const migrated = performance.now() - opened;
const after = answers(upgraded);
const now = { shown: reminders(upgraded), hidden: reminders(upgraded, "suppressed") };

const changed = { review: 0, "in doubt before, settled now": 0, "settled before, in doubt now": 0, "last confirmation": 0, counts: 0, any: 0 };
const unexplained = [];
for (const [id, was] of before) {
  const is = after.get(id);
  const differs = [was.review !== is.review, was.at !== is.at || was.by !== is.by, was.counts !== is.counts];
  if (differs[0]) changed.review += 1;
  if (was.review && !is.review) changed["in doubt before, settled now"] += 1;
  if (!was.review && is.review) changed["settled before, in doubt now"] += 1;
  if (differs[1]) changed["last confirmation"] += 1;
  if (differs[2]) changed.counts += 1;
  if (differs.some(Boolean)) {
    changed.any += 1;
    if (m.why[id].length === 0) unexplained.push([id, was, is]);
  }
}
// What a conversion of the hidden ones could still read after the columns are emptied.
const emptied = fork(m, start);
emptied.db.exec("UPDATE knowledge SET last_confirmed_at = NULL, last_confirmed_session_id = NULL, review_json = NULL");
const ids = new Set(old.hidden.map(({ sourceId }) => sourceId));
const stillThere = new Set([...now.shown, ...now.hidden].map(({ sourceId }) => sourceId));
// The stored text of a doubt is part of what an open review request compares (`knowledgeFingerprint`).
const { derivedColumn } = await wired("p30-feedback.js");
const doubt = upgraded.db.prepare(`SELECT ${derivedColumn("k", "review_json")} AS text FROM knowledge k WHERE id = ?`);
let sameText = 0;
let sameDoubt = 0;
for (const { id, text } of m.db.prepare("SELECT id, review_json AS text FROM knowledge WHERE review_json IS NOT NULL").all()) {
  const now = doubt.get(id).text;
  if (now && JSON.parse(now).sessionId === JSON.parse(text).sessionId) {
    sameDoubt += 1;
    if (now === text) sameText += 1;
  }
}
console.log(
  JSON.stringify(
    {
      sessions: count,
      rules: m.rules.length,
      "ms to upgrade": Math.round(migrated),
      changed,
      "changed without a corrected or voided report": unexplained.length,
      "same doubt after": sameDoubt,
      "and the same stored text": sameText,
      "knowledge reminders before": old.shown.length + old.hidden.length,
      "after": now.shown.length + now.hidden.length,
      "hidden before": ids.size,
      "of these still a reminder": [...ids].filter((id) => stillThere.has(id)).length,
      "still hidden with no conversion": now.hidden.length,
      "old fingerprint still readable after the columns are emptied": reminders(emptied, "suppressed").length,
    },
    null,
    1,
  ),
);
for (const one of unexplained.slice(0, 3)) console.log(JSON.stringify(one));
emptied.close();
upgraded.close();
m.close();
