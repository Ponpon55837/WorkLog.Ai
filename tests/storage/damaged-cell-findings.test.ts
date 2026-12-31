/*
 * The shortest case of each finding of the grid, one bad text in each. They fail today, so each is `it.fails`: when one
 * is fixed its test turns red here, and its lines leave `damaged-cell-known.ts`. A text that is read as if nothing was
 * stored shows in the answer being the one of an empty text.
 */
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { PROJECTIONS, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { redactDatabase } from "../../packages/storage/src/database-redaction.js";
import { runProjectionSlice } from "../../packages/storage/src/projector/projector.js";
import { DamagedWorlds, parts, type Column } from "../helpers/damaged-cell.js";
import { exported, onFile } from "../helpers/damaged-cell-lifecycle.js";
import { importThrough } from "../helpers/import-paths.js";
import { copySample } from "../helpers/sample-copy.js";
import type { WriteWorld } from "../helpers/write-world.js";

let worlds: DamagedWorlds;
let whole: ReturnType<typeof exported>;
beforeAll(() => {
  worlds = new DamagedWorlds();
  whole = exported(worlds.open());
});
afterAll(() => worlds.close());

/** Stores `text` in the first row that holds a value, or in the row of `id`. */
function put(db: DatabaseSync, column: Column, text: string, id?: string): void {
  const [table, name] = parts(column);
  const row = id ? "id = $id" : `rowid = (SELECT MIN(rowid) FROM ${table} WHERE ${name} IS NOT NULL)`;
  const { changes } = db
    .prepare(`UPDATE ${table} SET ${name} = $text WHERE ${row}`)
    .run({ $text: text, ...(id ? { $id: id } : {}) });
  expect(changes).toBe(1);
}

/** The seeded world with `text` in one cell. */
function damagedWorld(column: Column, text: string, id?: string): WriteWorld {
  const w = worlds.open();
  put(w.user.databaseHandle, column, text, id);
  return w;
}

const OPERATION = "30000000-0000-4000-8000-000000000001";

type Ask = (w: WriteWorld) => unknown;

const contextOf: Ask = ({ store, root }) => store.getContext(root);
const pagesOf: Ask = ({ store }) => store.listKnowledgePages();
const voidImpactOf: Ask = ({ store, ids }) => store.getSessionVoidImpact(ids.first!);
/** Takes in a file of the undamaged project. */
const importOf: Ask = (w) => importThrough("bundle", w.store, whole);
const redactionOf: Ask = ({ user }) =>
  onFile(
    user.databaseHandle,
    (databasePath, directory) => {
      const db = new DatabaseSync(databasePath);
      db.exec(`UPDATE sessions SET title = 'key ghp_${"D".repeat(36)}'`);
      db.close();
      redactDatabase({ databasePath, apply: true, backup: { directory: join(directory, "backups") } });
    },
    (path) => new DatabaseSync(path),
  );

/** Calls about other records too, which throw. */
const THROWS: ReadonlyArray<readonly [finding: string, what: string, column: Column, text: string, ask: Ask]> = [
  ["H1", "the context of the project", "knowledge_pages.sections_json", "{}", contextOf],
  ["H1", "the list of pages", "knowledge_pages.sections_json", "{}", pagesOf],
  ["H1", "what a void touches", "knowledge_pages.sections_json", "{}", voidImpactOf],
  ["H1", "the export", "knowledge_pages.sections_json", "{}", exported],
  ["H1", "an import", "knowledge_page_versions.sections_json", "[null]", importOf],
  ["H1", "an import", "session_decisions.left_json", "{}", importOf],
  [
    "H1",
    "the deletions",
    "project_deletion_audit.deleted_counts_json",
    "[]",
    ({ store }) => store.listProjectDeletionAudits(),
  ],
  ["H2", "the export", "session_diagrams.source", "{", exported],
  ["H2", "an import", "session_diagrams.source", "{", importOf],
  ["H2", "the masking of secrets", "session_diagrams.source", "{", redactionOf],
];
it.fails.each(THROWS)("%s: %s stands beside a bad %s (%s)", (_finding, _what, column, text, ask) => {
  ask(damagedWorld(column, text));
});

it.fails("H1: the context of the project stands beside an open report request with a bad source list", () => {
  const w = worlds.open();
  put(w.user.databaseHandle, "report_synthesis_requests.source_session_ids_json", "{}", w.ids.report);
  contextOf(w);
});

/** Calls about the damaged record alone, which throw instead of saying that it cannot be read. */
const OWN: ReadonlyArray<readonly [column: Column, text: string, id: string, ask: Ask]> = [
  [
    "report_synthesis_requests.calendar_json",
    "{}",
    "report",
    ({ store, ids }) => store.getReportSynthesisContext({ requestId: ids.report! }),
  ],
  [
    "metadata_backfill_requests.source_session_ids_json",
    '[{"a":1}]',
    "backfill",
    ({ store, ids }) => store.getMetadataBackfillContext({ requestId: ids.backfill! }),
  ],
  [
    "sessions.changed_files_provenance_json",
    "{}",
    "first",
    ({ store, ids }) => store.updateSessionMetadata({ sessionId: ids.first!, changedFiles: ["src/new.ts"] }),
  ],
];
it.fails.each(OWN)("M1: a bad %s (%s) is told by name", (column, text, id, ask) => {
  const w = worlds.open();
  put(w.user.databaseHandle, column, text, w.ids[id]);
  ask(w);
});

/** Writes sent twice, whose first answer is stored in the cell. */
const RETRIED: ReadonlyArray<readonly [column: Column, send: Ask]> = [
  [
    "knowledge_audit.after_json",
    ({ store, root }) =>
      store.recordKnowledge(
        { projectRoot: root, idempotencyKey: "k", kind: "gotcha", title: "Gate", body: "Shut." },
        "agent",
      ),
  ],
  [
    "knowledge_audit.changed_fields_json",
    ({ store, root, ids }) =>
      store.updateKnowledgeByPerson({
        projectRoot: root,
        knowledgeId: ids.rule!,
        title: "New",
        operationId: OPERATION,
      }),
  ],
  [
    "agent_review_submissions.results_json",
    ({ store, ids }) => {
      const verdict = {
        itemKind: "decision",
        itemId: ids.decision!,
        seen: "0",
        verdict: "reject",
        reason: "Seen.",
      } as const;
      store.submitAgentReviewVerdicts({ requestId: ids.review!, idempotencyKey: "v", verdicts: [verdict] });
    },
  ],
];
it.fails.each(RETRIED)("M1: a write is sent again after its %s went bad", (column, send) => {
  const w = worlds.open();
  send(w);
  const [table] = parts(column);
  const { id } = w.user.databaseHandle.prepare(`SELECT id FROM ${table} ORDER BY rowid DESC LIMIT 1`).get()!;
  put(w.user.databaseHandle, column, "{", String(id));
  send(w);
});

/** Answers that take an unreadable text for an empty one. */
const EMPTY: ReadonlyArray<readonly [finding: string, what: string, column: Column, empty: string, ask: Ask]> = [
  ["H4", "the pages a void touches", "knowledge_pages.sections_json", "[]", voidImpactOf],
  ["H4", "the reports a void touches", "report_summaries.source_session_ids_json", "[]", voidImpactOf],
  ["H4", "the pages that need review", "knowledge_pages.sections_json", "[]", pagesOf],
  [
    "H4",
    "the candidates' requests",
    "knowledge_candidate_requests.source_session_ids_json",
    "[]",
    ({ store }) => store.listKnowledgeCandidates(),
  ],
  ["H4", "the recent decisions", "sessions.work_summary_json", "{}", contextOf],
  ["H4", "the Sessions", "sessions.changed_files_json", "[]", ({ store }) => store.listSessions()],
];
it.fails.each(EMPTY)("%s: %s are not said to be none for a bad %s", (_finding, _what, column, empty, ask) => {
  expect(ask(damagedWorld(column, "{"))).not.toEqual(ask(damagedWorld(column, empty)));
});

it.fails.each([31, 46])("H1: schema %i is upgraded beside a bad knowledge_pages.sections_json", (version) => {
  const { databasePath, directory } = copySample(`tests/fixtures/upgrade/schema-${version}.sqlite`);
  const db = new DatabaseSync(databasePath);
  put(db, "knowledge_pages.sections_json", "{}");
  db.close();
  new WorkIntelligenceStore(databasePath, { backup: { directory: join(directory, "backups") } }).close();
});

it.fails("H3: the files of a later Session are found beside a bad knowledge_waiting.patterns_json", () => {
  const w = damagedWorld("knowledge_waiting.patterns_json", "{}");
  const later = { idempotencyKey: "later", title: "Later", summary: "Later.", changedFiles: ["src/later.ts"] };
  w.user.finalizeSession({ projectRoot: w.root, ...later });
  const db = w.store.databaseHandle;
  for (const projection of PROJECTIONS) runProjectionSlice(db, projection, "changes", { maxEntities: 500 });
  expect(db.prepare("SELECT 1 FROM session_paths WHERE path_exact = 'src/later.ts'").get()).toBeDefined();
});

const RETIRED = "SELECT COUNT(*) AS items FROM outstanding_items WHERE retired_at IS NOT NULL";

/** How many outstanding items left their lists when the first Session's summary was `text` during an import. */
function retiredByImport(text?: string): unknown {
  const w = text === undefined ? worlds.open() : damagedWorld("sessions.work_summary_json", text);
  importOf(w);
  return w.user.databaseHandle.prepare(RETIRED).get()!.items;
}

/** The same of the upgrade of an old database. */
function retiredByUpgrade(version: number, text?: string): unknown {
  const { databasePath, directory } = copySample(`tests/fixtures/upgrade/schema-${version}.sqlite`);
  const db = new DatabaseSync(databasePath);
  const item = db.prepare("SELECT source_session_id AS id FROM outstanding_items WHERE status = 'pending'").get()!;
  if (text !== undefined) put(db, "sessions.work_summary_json", text, String(item.id));
  db.close();
  const store = new WorkIntelligenceStore(databasePath, { backup: { directory: join(directory, "backups") } });
  const { items } = store.databaseHandle.prepare(RETIRED).get()!;
  store.close();
  return items;
}

it("leaves every outstanding item in its list where the summaries are whole", () => {
  expect([retiredByImport(), retiredByUpgrade(31), retiredByUpgrade(46)]).toEqual([0, 0, 0]);
});
it.fails("H5: an import leaves the items of a bad sessions.work_summary_json", () => {
  expect(retiredByImport("{")).toBe(0);
});
it.fails.each([31, 46])("H5: the upgrade of schema %i leaves the items of a bad work summary", (version) => {
  expect(retiredByUpgrade(version, "{")).toBe(0);
});

it.fails("H5: a request whose bad source list cannot be read stays open", () => {
  const w = damagedWorld("metadata_backfill_requests.source_session_ids_json", "{");
  w.store.getMetadataBackfillContext({ requestId: w.ids.backfill! });
  const { status } = w.user.databaseHandle.prepare("SELECT status FROM metadata_backfill_requests").get()!;
  expect(status).not.toBe("completed");
});

it.fails.each(["tags_json", "references_json", "applies_to_json"])(
  "H6: a new title keeps a bad knowledge.%s",
  (name) => {
    const w = worlds.open();
    put(w.user.databaseHandle, `knowledge.${name}`, "{damaged", w.ids.rule);
    const said = w.store.updateKnowledge({ projectRoot: w.root, knowledgeId: w.ids.rule!, title: "New" }, "agent");
    if (said.outcome !== "knowledge_updated") return; // Only a write that was done can have lost it.
    const kept = `SELECT ${name} AS text FROM knowledge WHERE ${name} = '{damaged'`;
    expect(w.user.databaseHandle.prepare(kept).get()).toBeDefined();
  },
);

it.fails("H7: a project is taken in from its own export beside a bad knowledge.tags_json", () => {
  const file = exported(damagedWorld("knowledge.tags_json", "{"));
  importThrough("bundle", worlds.open().store, file);
});
