// The lab of the last round with this round's design joined to it. Nothing on disk changes: hooks edit files as they
// are loaded, each edit names text that must occur exactly once, so a changed product or lab stops here. The labs, truth,
// enumerations and scenes of the earlier rounds are loaded as they are; only what they import as `./rule.mjs` is ours.
import { registerHooks } from "node:module";
import { URL } from "node:url";

const HELD = "(k.status = 'active' OR k.status_overridden = 1)";
const EDITS = {
  "/packages/storage/dist/knowledge-service.js": [
    // Read at each use, so one process can run the wrong version and the controls too.
    ['const CHAIN_COLUMNS = "k.id, k.project_id AS projectId, k.status, k.supersedes_id AS supersedesId";', "const CHAIN_COLUMNS = { toString: () => globalThis.flag.chainColumns() };"],
    ["export function archiveKnowledge(db, ids, now) {", 'export function archiveKnowledge(db, ids, now, flagSql = "status_overridden = 0, ") {'],
    ["SET status = 'archived', updated_at", "SET status = 'archived', ${flagSql}updated_at"],
    ["const cleanCurrent = { ...current, ...currentSanitized.value };", "$&\n if (input.status !== undefined) globalThis.flag?.begin(this.db, [current.id]);"],
    ['next.status === "archived" && current.status !== "archived"', 'next.status === "archived" && (current.status !== "archived" || globalThis.flag?.isHeld(this.db, current.id))'],
    ["knowledge.supersedesId = superseded.id;", "$&\n globalThis.flag?.begin(this.db, [superseded.id]);"],
    ["const archived = archiveKnowledge(this.db, supersededKnowledge(this.db, [knowledge.id]), createdAt);", "$&\n globalThis.flag?.recorded(this.db, knowledge.id);"],
    ["WHERE k.project_id = ? AND k.status = 'active' AND k.convention_confirmed_at IS NOT NULL\n                 AND", "WHERE k.project_id = ? AND ${globalThis.flag?.placeSql() ?? \"k.status = 'active'\"} AND k.convention_confirmed_at IS NOT NULL\n                 AND"],
    [".run(auditId, knowledge.id, knowledge.projectId, sessionId ?? null, kind, occurredAt);", "$&\n globalThis.flag?.reported(this.db, [knowledge.id]);"],
    ['this.db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE id = ?").run(updatedAt, confirmation.id);', "$&\n globalThis.flag?.reported(this.db, [knowledgeId]);"],
  ],
  "/packages/storage/dist/session-record-service.js": [
    ['this.insertVoidAudit("session", input.sessionId, input.sessionId, projectId, input.voided, reason, occurredAt);', "$&\n globalThis.flag?.reported(this.db, globalThis.flag.itemsOf(this.db, [input.sessionId]));"],
  ],
  "/packages/storage/dist/session-deletion-service.js": [
    ["// drops the search triggers' OR IGNORE, so an already-dirty Knowledge row would abort the delete. A confirmation", "$&\n const reportedOn = globalThis.flag?.itemsOf(this.db, [sessionId]);"],
    ['this.db.prepare("DELETE FROM sessions WHERE id = ?").run(sessionId);', "$&\n globalThis.flag?.reported(this.db, reportedOn);"],
  ],
  "/packages/storage/dist/project-data-transfer.js": [
    ["AND status = 'active' AND review_json IS NULL GROUP BY project_id\")", "AND ${globalThis.flag?.placeSql()?.replaceAll(\"k.\", \"\") ?? \"status = 'active'\"} AND review_json IS NULL GROUP BY project_id`)"],
    ['.prepare("SELECT project_id, COUNT(*) AS total FROM knowledge WHERE convention_confirmed_at', ".prepare(`SELECT project_id, COUNT(*) AS total FROM knowledge WHERE convention_confirmed_at"],
    ["const reversed = reversedConfirmations(", "const reversed = globalThis.flag?.derives() ? [] : reversedConfirmations("],
    // The file's review is what the file's computer derived: whether the row is in doubt here is known at the end.
    ["        : full.review_json !== null && full.review_json !== undefined\n            ? \"needs_review\"\n            : full.title", "        : !globalThis.flag?.derives() && full.review_json !== null && full.review_json !== undefined\n            ? \"needs_review\"\n            : full.title"],
    ["applyDecisionSets(this.db, plan.decisionSets);", "globalThis.flag?.planned(this.db, plan);\n $&"],
  ],
  "/packages/storage/dist/database-initialization.js": [
    // An upgrade step keeps the function of its own time: the column is not there yet.
    ["timeHashes: STORED_TIME_HASHES, archiveKnowledge };", 'timeHashes: STORED_TIME_HASHES, archiveKnowledge: (db, ids) => archiveKnowledge(db, ids, undefined, globalThis.newArchiveAtUpgrade ? undefined : "") };'],
  ],
  // The three confirmation columns are left out where a version is meant, never where the truth reads a row.
  "/p40-version-vector/content.mjs": [
    ["...(NOT_CONTENT[table] ?? [])].includes(column),", "...(NOT_CONTENT[table] ?? [])].includes(column) && !(globalThis.flag?.asVersions && DERIVED.has(column)),"],
    ["export const contentColumns = (table) =>", 'const DERIVED = new Set(["last_confirmed_at", "last_confirmed_session_id", "review_json"]);\n$&'],
    ['const pair = clearing === "none"', 'const pair = clearing === "none" || globalThis.flag?.asVersions'],
  ],
};
const edited = (url, context, next) => {
  const loaded = next(url, context);
  const edits = Object.entries(EDITS).find(([path]) => url.endsWith(path))?.[1];
  if (!edits) return loaded;
  let source = String(loaded.source);
  for (const [from, to] of edits) {
    if (source.split(from).length !== 2) throw new Error(`Not exactly once in ${url}: ${from}`);
    source = source.replace(from, () => to.replace("$&", () => from));
  }
  return { ...loaded, source };
};
registerHooks({ load: edited });

const past = await import("../p40-import-flag/lab.mjs");
export const { flag, lib, content, versions, history, cases, settle, mismatches, pending, own } = past;
// Registered last, so it is asked first: the earlier rounds' worlds import through the rule of this folder.
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === "./rule.mjs" && context.parentURL?.includes("/p40-import-rule/") ? { url: new URL("./rule.mjs", import.meta.url).href, shortCircuit: true } : next(specifier, context),
});
const answer = await import("./answer.mjs");
const held = await import("../p40-import-flag/held.mjs");

const HELD_WRONG = new Set(["never", "written only", "cycles count", "one step", "new link only", "imports only", "flag stays", "held before archived", "raw status in the file", "flips are versions", "import keeps the flag"]);
const start = flag.start;
Object.assign(flag, {
  answers: false,
  asVersions: false,
  open: [],
  start(rule = {}, wrong, truth) {
    start(Boolean(rule.flag), wrong, truth);
    Object.assign(flag, { answers: Boolean(rule.answers), open: [], bumped: 0, flipped: { local: 0, localSilent: 0, imported: 0, importedGave: 0 }, reports: { valid: 0, lost: 0, revived: 0, unlike: 0 }, drift: [], tailGave: 0 });
  },
  derives: () => flag.on && flag.answers && flag.wrong !== "the tail withdraws",
  versionContent(run) {
    const was = flag.asVersions;
    flag.asVersions = flag.derives();
    try {
      return run();
    } finally {
      flag.asVersions = was;
    }
  },
  install: (db) => flag.versionContent(() => held.install(db, content, versions.ALLOCATE, { raw: flag.wrong === "flips are versions" })),
  chainColumns: () => `k.id, k.project_id AS projectId, ${flag.answers && flag.wrong !== "chains read status" ? `${held.own("k.")} AS status` : "k.status"}, k.supersedes_id AS supersedesId`,
  placeSql: () => (flag.answers && flag.wrong !== "places read status" ? HELD : undefined),
  isHeld: (db, id) => flag.answers && flag.wrong !== "mark stays" && Boolean(db.prepare("SELECT status_overridden AS n FROM knowledge WHERE id = ?").get(id)?.n),
  begin(db, ids) {
    if (flag.on && flag.answers) flag.open.push(answer.chainsOf(db, ids));
  },
  /** The end of a local write of a state: holds and frees, then gives the answer its versions. */
  local(db, id) {
    if (!flag.on) return;
    if (flag.wrong !== "imports only") held.settle(db, [id], flag.wrong);
    if (flag.wrong === "held before archived" || flag.open.length === 0) return;
    const before = flag.open.pop();
    flag.bumped += answer.answered(db, before, versions.ALLOCATE, flag.wrong).length;
    const moved = answer.flips(before, answer.chainsOf(db, [...before.keys()]));
    flag.flipped.local += moved.length;
    flag.flipped.localSilent += moved.filter(({ gave }) => !gave).length;
  },
  recorded(db, id) {
    if (flag.answers) flag.local(db, id);
  },
  itemsOf: (db, sessions) => db.prepare("SELECT DISTINCT knowledge_id AS id FROM knowledge_feedback WHERE session_id IN (SELECT value FROM json_each(?))").all(JSON.stringify(sessions)).map(({ id }) => id),
  /** After a local write of a report. `drift`: where the product of today shows something else than the reports give. */
  reported(db, ids) {
    if (flag.derives() && flag.wrong !== "derived by imports only") flag.drift.push(...answer.rederive(db, ids));
  },
  planned(db, plan) {
    if (!flag.derives()) return;
    const rows = (table) => plan.rows[table].filter(({ disposition }) => disposition === "add" || disposition === "update").map(({ row }) => row);
    flag.plan = { sent: plan.rows.knowledge_feedback.map(({ row }) => row), items: rows("knowledge").map(({ id }) => String(id)), reports: rows("knowledge_feedback").map((row) => String(row.knowledge_id)), sessions: rows("sessions").map(({ id }) => String(id)) };
  },
  after(db) {
    if (!flag.on) return flag.verify(db);
    const before = flag.answers ? answer.chainsOf(db, [...new Set(flag.touched)]) : undefined;
    const { changed } = held.settle(db, flag.touched, HELD_WRONG.has(flag.wrong) ? flag.wrong : undefined);
    if (flag.wrong === "the tail gives versions") for (const id of changed) db.prepare(`UPDATE row_versions SET vv = ${versions.ALLOCATE} WHERE tbl = 'knowledge' AND id = ?`).run(id);
    if (before) {
      const moved = answer.flips(before, answer.chainsOf(db, [...before.keys()]));
      flag.flipped.imported += moved.length;
      flag.flipped.importedGave += moved.filter(({ gave }) => gave).length;
    }
    if (flag.derives()) {
      const { sent, items, reports, sessions } = flag.plan;
      const merged = flag.wrong === "reports not merged" ? [] : answer.mergeReports(db, sent);
      const ids = [...items, ...(flag.wrong === "only written items" ? [] : [...reports, ...merged]), ...(flag.wrong === "sessions forgotten" ? [] : flag.itemsOf(db, sessions))];
      answer.rederive(db, ids, { keepMark: flag.wrong === "doubt keeps the mark" });
    }
    flag.verify(db);
  },
});
const verify = flag.verify;
flag.verify = (db) => {
  verify(db);
  if (flag.derives()) flag.reports.unlike += answer.unlikeReports(db).length;
};
export const { chainsOf, questionOf, rederive, confirmationOf, unlikeReports, places, mergeReports } = answer;
