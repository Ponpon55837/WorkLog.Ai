// Every statement that gives a stored cell another text is listed here with what becomes of one nobody can read: never an
// empty answer written back in silence; the same of every one that deletes its row. A new statement, or one that names its column in a substitution, is red.
import { existsSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { TIME_COLUMN_COPIES, TIME_COLUMNS, type FinalizeSessionInput } from "../../packages/core/src/index.js";
import { REFERENCES } from "../../packages/storage/src/deletion-record.js";
import { dropTextMarks } from "../../packages/storage/src/replaced-text.js";
import { receiptRevisionAssignment } from "../../packages/storage/src/session-receipt.js";
import { CELLS } from "../../packages/storage/src/stored-cells.js";
import { fixture } from "../helpers/repro-fixture.js";
import { storageSources } from "../helpers/stored-read-scan.js";
import { scanStoredDeletions, scanStoredWrites } from "../helpers/stored-write-scan.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
const COLUMNS = new Set(Object.values(CELLS).flatMap((cells) => Object.keys(cells)));

interface Ruling {
  /** What becomes of a text that nobody can read. */
  readonly rule: string;
  /** The test that is red without it: a file, and the title where the file is not about this alone. */
  readonly guard: readonly [file: string, title?: string];
  readonly writes: Readonly<Record<string, number>>;
}

const RULINGS: readonly Ruling[] = [
  {
    rule: "the old text goes to the history of the Session first, and the answer names the part",
    guard: ["tests/server/damaged-cell-writes-sessions.test.ts"],
    writes: {
      "changed-files-write.ts writeChangedFiles sessions changed_file_changes_json": 1,
      "changed-files-write.ts writeChangedFiles sessions changed_files_json": 1,
      "changed-files-write.ts writeChangedFiles sessions changed_files_provenance_json": 1,
      "session-record-service.ts SessionRecordService.applyVerification sessions verification_json": 1,
      "session-record-service.ts SessionRecordService.applyWorkSummary sessions work_summary_json": 1,
    },
  },
  {
    rule: "the same for the record that a finalize completes",
    guard: ["tests/mcp/damaged-cell-writes.test.ts"],
    writes: {
      "store.ts AgentStore.finalizeSession sessions changed_file_changes_json": 1,
      "store.ts AgentStore.finalizeSession sessions changed_files_json": 1,
      "store.ts AgentStore.finalizeSession sessions changed_files_provenance_json": 1,
      "store.ts AgentStore.finalizeSession sessions verification_json": 1,
      "store.ts AgentStore.finalizeSession sessions work_summary_json": 1,
    },
  },
  {
    rule: "what is left of a decision is kept in the history of its Session, and a silent write asks first whether it reads",
    guard: ["tests/mcp/damaged-cell-writes.test.ts"],
    writes: {
      "decision-left.ts storeDecisionsLeft session_decisions left_json": 2,
      "session-decision-service.ts replaceSessionDecisions session_decisions left_json": 1,
    },
  },
  {
    rule: "an import takes the side that reads, keeps the other text, and asks where neither or both could stand",
    guard: ["tests/storage/unreadable-cells-exchange.test.ts", "end on every computer as the rule says, step by step"],
    writes: {
      "project-data-decision-sets.ts applyDecisionSets session_decisions left_json": 1,
      "project-data-transfer.ts updateStatement $ $": 1,
    },
  },
  {
    rule: "an edit keeps the parts it does not name as they are, and the history has the text of one it replaces",
    guard: ["tests/server/damaged-cell-writes-knowledge.test.ts"],
    writes: {
      "knowledge-service.ts KnowledgeService.storeEdited knowledge applies_to_json": 1,
      "knowledge-service.ts KnowledgeService.storeEdited knowledge references_json": 1,
      "knowledge-service.ts KnowledgeService.storeEdited knowledge tags_json": 1,
    },
  },
  {
    rule: "a whole save replaces them knowingly, and the version before keeps its own; an update of sections is refused",
    guard: ["tests/server/damaged-cell-writes-knowledge.test.ts"],
    writes: {
      "knowledge-page-service.ts KnowledgePageService.applySectionUpdate knowledge_pages sections_json": 1,
      "knowledge-page-service.ts KnowledgePageService.writeVersion knowledge_pages sections_json": 1,
    },
  },
  {
    rule: "marks say what is checked: without one that reads, every source is to be checked again",
    guard: [
      "tests/storage/knowledge-page-source-marks.test.ts",
      "keeps no name of a deleted Session, and every other source to be checked (k %s)",
    ],
    writes: {
      "knowledge-page-import.ts PageImport.writeMarks knowledge_pages source_marks_json": 1,
      "knowledge-page-service.ts KnowledgePageService.applySectionUpdate knowledge_pages source_marks_json": 1,
      "knowledge-page-service.ts KnowledgePageService.writeVersion knowledge_pages source_marks_json": 1,
      "knowledge-page-source-marks.ts dropMarkedSource knowledge_pages source_marks_json": 1,
    },
  },
  {
    rule: "a basis nobody can read gives every Session that may be late; a deletion puts a text in its place that nobody can read either",
    guard: ["tests/storage/unreadable-deleted-names.test.ts", "is in no cell nobody can read either: a %s"],
    writes: {
      "knowledge-page-import.ts PageImport.settle knowledge_pages review_basis_json": 2,
      "knowledge-page-progress.ts shrinkReviewBases knowledge_pages review_basis_json": 1,
      "knowledge-page-service.ts KnowledgePageService.writeProgress knowledge_pages review_basis_json": 1,
    },
  },
  {
    rule: "a list of what a confirmation saw that may hold the deleted name becomes one that nobody can read",
    guard: [
      "tests/storage/knowledge-feedback-rule.test.ts",
      "keeps no id of a deleted Session in a list nobody can read, here or from a file",
    ],
    writes: { "knowledge-feedback.ts forgetSeenSession knowledge_feedback seen_json": 1 },
  },
  {
    rule: "a record of an import that names what was deleted loses its text, for a text that says nothing",
    guard: ["tests/storage/unreadable-deleted-names.test.ts", "is in no cell nobody can read either: a %s"],
    writes: {
      "project-data-unreadable-cells.ts forgetReplacedCells project_data_import_audits remapped_paths_json": 1,
    },
  },
  {
    rule: "who took a mark away stays unknown, which puts none back; a new answer of a person or a file replaces it",
    guard: [
      "tests/storage/knowledge-conventions-answer.test.ts",
      "is not put back, by a file or a restore, where nobody can read who took it away",
    ],
    writes: {
      "knowledge-conventions.ts writeConventionMark knowledge convention_withdrawal_json": 1,
      "project-data-transfer.ts bringConventions knowledge convention_withdrawal_json": 1,
    },
  },
  {
    rule: "the cell of the call that writes the record whole now: the text before was of another call",
    guard: ["tests/mcp/damaged-cell-writes.test.ts"],
    writes: {
      "store.ts AgentStore.finalizeSession sessions request_fingerprint": 1,
      "store.ts AgentStore.keepFirstWrite sessions request_fingerprint": 1,
    },
  },
  {
    rule: "a correction leaves the cell that nobody can read as it is: it proves no repeat and marks no text",
    guard: ["tests/storage/stored-cell-writers.test.ts", "the cell of a call nobody can read"],
    writes: { "replaced-text.ts moveTextMarks sessions request_fingerprint": 1 },
  },
  {
    rule: "once words are hidden the cell goes as a whole, for it may hold a mark of them",
    guard: ["tests/storage/stored-cell-writers.test.ts", "the cell of a call nobody can read"],
    writes: { "replaced-text.ts dropTextMarks sessions request_fingerprint": 1 },
  },
  {
    rule: "one nobody can read is passed over: nothing in it is shown, so nothing in it can be hidden by its parts",
    guard: ["tests/storage/damaged-cell-import.test.ts"],
    writes: { "project-data-overwritten.ts hideInTextHistory work_events details_json": 1 },
  },
  {
    rule: "masked as the text it is, whole: nothing of it is read or lost but the words to hide",
    guard: ["tests/storage/damaged-cell-maintenance.test.ts"],
    writes: {
      "database-redaction.ts hideSessionCopies.hide $ $": 1,
      "database-redaction.ts maskedWriter $ $": 1,
      "stored-times.ts respellStoredTimes.update $ $": 1,
    },
  },
  {
    rule: "made from the verdicts and the pages of this call, whatever stood there",
    guard: ["tests/server/damaged-cell-writes-requests.test.ts"],
    writes: { "agent-review-service.ts AgentReviewService.close agent_review_requests completion_pages_json": 1 },
  },
  {
    rule: "a reply past its retention is cleared whole, read or not",
    guard: [
      "tests/storage/work-summary-history-prune.test.ts",
      "empties only rows older than the retention window and keeps the request",
    ],
    writes: {
      "session-record-service.ts SessionRecordService.pruneWorkSummaryUpdateHistory session_work_summary_updates previous_work_summary_json": 1,
      "session-record-service.ts SessionRecordService.pruneWorkSummaryUpdateHistory session_work_summary_updates resulting_work_summary_json": 1,
    },
  },
  {
    rule: "a count that nobody can read starts again under a new author, which no other computer takes for its own",
    guard: ["tests/storage/unreadable-versions.test.ts", "goes on under a new author, and is counted from there: %s"],
    writes: {
      "finalize-drawings.ts countContentChanged sessions vv": 1,
      "project-data-transfer.ts writeVersions $ vv": 1,
      "row-versions.ts dropFirstCodes $ vv": 1,
      "schema-migrations.ts updateStampsSql $ vv": 1,
      "session-link-merge.ts writeLink session_links $": 1,
    },
  },
  {
    rule: "a projection is made from the facts again, and what it keeps for itself is no fact",
    guard: ["tests/storage/damaged-cell-rebuild.test.ts"],
    writes: {
      "projector/knowledge-waiting.ts afterWaitingRow knowledge_waiting $": 1,
      "projector/knowledge-waiting.ts store knowledge_waiting $": 1,
      "projector/projector.ts owe projection_state owed_segments": 1,
      "projector/projector.ts replaceRows $ $": 1,
    },
  },
  {
    rule: "an upgrade: a column it has just made, or one that it answers anew for every row",
    guard: ["tests/storage/damaged-cell-upgrade.test.ts"],
    writes: {
      "first-versions.ts writeFirstVersions $ vv": 1,
      "knowledge-page-source-landing.ts landSourceMarks knowledge_pages source_marks_json": 1,
      "schema-migrations.ts MIGRATIONS report_synthesis_requests calendar_json": 1,
      "schema-migrations.ts applySchemaMigrations schema_migrations report": 1,
      "schema-migrations.ts deriveKnowledgeAnswers knowledge convention_withdrawal_json": 1,
      "schema-migrations.ts deriveKnowledgeAnswers knowledge review_json": 1,
    },
  },
  {
    rule: "the column it names in a substitution holds a time, an ID, a count or a stamp, and no cell",
    guard: ["tests/storage/stored-cell-writers.test.ts", "names no cell in a substitution that is said to name none"],
    writes: {
      "changed-files-write.ts writeChangedFiles sessions $": 1,
      "deletion-record.ts returnReferences $ $": 1,
      "request-merge.ts applyRequestEffects $ $": 1,
      "schema-migrations.ts stampedTableSql $ $": 1,
      "schema-migrations.ts updateStampsSql $ $": 1,
      "session-record-service.ts SessionRecordService.applyVerification sessions $": 1,
      "session-record-service.ts SessionRecordService.setSessionVoid sessions $": 1,
      "session-record-service.ts SessionRecordService.updateSessionMetadata sessions $": 1,
      "store.ts AgentStore.finalizeSession sessions $": 1,
      "stored-times.ts storedTimeCopyTriggers $ $": 1,
      "stored-times.ts timeColumnCopyFollowSql $ $": 1,
    },
  },
];

/** What becomes of a text nobody can read in a row that a statement deletes. */
const DELETION_RULINGS: readonly Ruling[] = [
  {
    rule: "the history of the Session keeps what the decision left first",
    guard: ["tests/storage/unreadable-left-kept.test.ts"],
    writes: {
      "project-data-decision-sets.ts applyDecisionSets session_decisions": 1,
      "session-decision-service.ts replaceSessionDecisions session_decisions": 1,
    },
  },
  {
    rule: "a person deletes the record for good, and nothing of it may stay",
    guard: ["tests/server/damaged-cell-deletions.test.ts"],
    writes: {
      "knowledge-page-deletion-service.ts KnowledgePageDeletionService.removePage knowledge_page_versions": 1,
      "knowledge-page-deletion-service.ts KnowledgePageDeletionService.removePage knowledge_pages": 1,
      "project-deletion-service.ts ProjectDeletionService.removeProject agent_read_audit": 1,
      "project-deletion-service.ts ProjectDeletionService.removeProject agent_review_requests": 1,
      "project-deletion-service.ts ProjectDeletionService.removeProject agent_review_submissions": 1,
      "project-deletion-service.ts ProjectDeletionService.removeProject knowledge_feedback": 1,
      "project-deletion-service.ts ProjectDeletionService.removeProject knowledge_page_versions": 1,
      "project-deletion-service.ts ProjectDeletionService.removeProject knowledge_pages": 1,
      "project-deletion-service.ts ProjectDeletionService.removeProject session_decisions": 1,
      "project-deletion-service.ts ProjectDeletionService.removeProject session_diagrams": 1,
      "project-deletion-service.ts ProjectDeletionService.removeProject session_links": 1,
      "project-deletion-service.ts deleteByIds $": 1,
      "report-synthesis-service.ts ReportSynthesisService.deleteReportSummary report_summaries": 1,
      "session-deletion-service.ts SessionDeletionService.removeSession outstanding_items": 1,
      "session-deletion-service.ts SessionDeletionService.removeSession sessions": 1,
    },
  },
  {
    rule: "a drawing goes whole for what the same call, or the newer computer, drew in its place, read or not",
    guard: ["tests/storage/finalize-drawings.test.ts", "stay out once taken out, whatever an earlier file says"],
    writes: {
      "diagram-service.ts DiagramService.replaceWithFinalize session_diagrams": 2,
      "project-data-diagram-sets.ts applyDiagramSets session_diagrams": 1,
    },
  },
  {
    rule: "only an event whose details read and say what it is of: one nobody can read stays",
    guard: ["tests/mcp/damaged-cell-writes.test.ts"],
    writes: {
      "server-facts.ts deleteLocalFacts work_events": 1,
      "server-facts.ts deleteReplacedEvents work_events": 1,
    },
  },
  {
    rule: "a record of a read past its retention goes by its time alone",
    guard: ["tests/storage/agent-read-audit.test.ts"],
    writes: { "agent-read-audit-service.ts AgentReadAuditService.prune agent_read_audit": 1 },
  },
  {
    rule: "an upgrade: the same report or link stands in another row",
    guard: ["tests/storage/damaged-cell-upgrade.test.ts"],
    writes: {
      "knowledge-feedback.ts convertStoredReports knowledge_feedback": 1,
      "schema-migrations.ts settleStoredLinks session_links": 1,
    },
  },
  {
    rule: "a projection is made from the facts again, and what it keeps for itself is no fact",
    guard: ["tests/storage/damaged-cell-rebuild.test.ts"],
    writes: {
      "projector/knowledge-page-state.ts forgetProject $": 1,
      "projector/projector.ts replaceRows $": 1,
      "projector/projector.ts resetProjection $": 1,
      "projector/session-paths.ts forgetProject knowledge_waiting": 1,
      "projector/session-paths.ts forgetProject session_paths": 1,
      "projector/session-paths.ts writePaths session_paths": 1,
      "query/page-anchors.ts CLEAR_SQL $": 1,
      "sqlite-fts.ts emptyDerivedTables $": 1,
    },
  },
];

it("the cell of a call nobody can read", () => {
  const { store, db, project } = fixture();
  const { root } = project("writers");
  const made = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "writers",
    title: "Fictional title",
    summary: "Fictional <private>words</private> of a person.",
    workSummary: { outcomes: ["Fictional outcome"], scope: [], decisions: [], verification: [], nextSteps: [] },
    verification: { status: "passed" },
  } as FinalizeSessionInput);
  if (made.outcome !== "finalized") throw new Error(made.outcome);
  const { id } = made.session;
  const cell = () => db.prepare("SELECT request_fingerprint AS text FROM sessions WHERE id = ?").get(id)!.text;
  for (const text of ['{"~entry":2,"marks":{"summary":"', '["0123abcd"]']) {
    db.prepare("UPDATE sessions SET request_fingerprint = ? WHERE id = ?").run(text, id);
    store.updateSessionTitle({ sessionId: id, title: `Fictional ${text.length}` });
    expect(cell()).toBe(text);
    dropTextMarks(db, id);
    expect(cell()).toBeNull();
  }
});

it("names no cell in a substitution that is said to name none", () => {
  const times = Object.entries(TIME_COLUMNS).flatMap(([table, columns]) =>
    Object.keys(columns).map((column) => ({ table, column })),
  );
  const named = [...REFERENCES, ...TIME_COLUMN_COPIES, ...times];
  const cells: Readonly<Record<string, object>> = CELLS;
  expect(named.length).toBeGreaterThan(80);
  expect(named.filter(({ table, column }) => column in (cells[table] ?? {}))).toEqual([]);
  // Of a Session it is the one assignment of its receipt.
  expect(receiptRevisionAssignment("1", "2", { json: "3", confirmed: "4" })).toMatch(/^receipt_revision = CASE/u);
});

describe.each([
  ["gives a stored cell another text", RULINGS, scanStoredWrites(storageSources(ROOT), COLUMNS)],
  [
    "deletes a row with a stored cell",
    DELETION_RULINGS,
    scanStoredDeletions(storageSources(ROOT), new Set(Object.keys(CELLS))),
  ],
])("every statement that %s", (_name, rulings, found) => {
  it("has a ruling, and each ruling a statement", () => {
    const ruled = rulings.flatMap(({ writes }) => Object.entries(writes));
    expect(new Set(ruled.map(([key]) => key)).size).toBe(ruled.length);
    expect(Object.fromEntries([...found].sort())).toEqual(Object.fromEntries(ruled.sort()));
  });

  it.each(rulings.map(({ rule, guard }) => [rule, guard] as const))("is guarded: %s", (_rule, [file, title]) => {
    expect(existsSync(`${ROOT}${file}`)).toBe(true);
    if (title) expect(readFileSync(`${ROOT}${file}`, "utf8")).toContain(`"${title}"`);
  });
});
