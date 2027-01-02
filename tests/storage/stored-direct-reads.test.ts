// A stored column is read through `CELLS` with `decode`, or through the two expressions of `stored-cell-sql.ts`. Whatever
// else takes a JSON text apart is listed here with why that text is no stored cell; one that is not listed is red.
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { scanDirectReads, storageSources } from "../helpers/stored-read-scan.js";

const sources = storageSources(fileURLToPath(new URL("../../", import.meta.url)));

/** `JSON.parse`, by why it reads no stored cell. */
const PARSES = {
  "SQL of the same read put the text together from columns; a text it takes from a stored value passed its cell": {
    "knowledge-doubt.ts KnowledgeDoubtReader.standingContradictions": 1,
    "knowledge-feedback.ts parseReportTotals": 1,
    "knowledge-feedback.ts sourceStateOf": 1,
    "knowledge-forks.ts keptBranches": 1,
    "knowledge-history-pages.ts toKnowledgeChange.values": 1,
    "knowledge-page-requests.ts shownRequests": 1,
    "knowledge-staleness.ts laterSessionsByPath": 1,
    "project-data-difference-rows.ts readDifferenceRows": 1,
    "project-data-overwritten.ts heldInNotes": 1,
    "project-data-overwritten.ts hideInTextHistory": 1,
    "project-data-overwritten.ts listIn": 1,
    "query/closing-event.ts readClosing": 1,
    "query/decision-follow-up.ts readFollowUp": 1,
    "query/graph-files.ts listedTotals": 1,
    "query/session-order.ts keysOf": 1,
    "query/thread-starts.ts readThreadStarts": 1,
    "query/validity.ts gapTexts": 1,
    "report-service.ts ReportReadService.getReportPeriodMetrics": 1,
    "search-term-hits.ts readTermHits": 1,
    "void-impact.ts knowledgeFrom": 1,
    "void-impact.ts readableReports": 1,
  },
  "the same call wrote the text: a list for masking, the words of a scan, a row set aside on disk": {
    "database-redaction.ts readAsList": 1,
    "diagram-source-redaction.ts maskArchitectureDiagram": 1,
    "list-search-scan.ts recordHolds": 1,
    "outstanding-item-membership.ts maskedList": 1,
    "project-data-spill.ts ProjectDataSpill.read": 1,
  },
  "a text from outside, checked by its own reader: an import file, a cursor, a review token": {
    "knowledge-page-service.ts reviewTokenPayload": 1,
    "project-data-import-stream.ts ProjectDataImportStreamReader.parseRow": 1,
    "project-data-import-stream.ts ProjectDataImportStreamReader.parseValue": 1,
    "query/cursor-codec.ts decodeCursor": 1,
  },
  "how the text is spelled, or where its strings stand, with no answer about what it says; one that is no JSON stays as written":
    {
      "database-redaction.ts replaceListItems": 1,
      "first-versions.ts said": 1,
      "project-data-transfer.ts normalizeUnorderedJson": 1,
      "secret-redaction.ts redactJsonText": 2,
      "stored-json-shapes.ts redactChangedFilesProvenanceJson": 2,
    },
};

/** SQL that takes a JSON text apart in a function that names neither expression, by why it needs none. */
const STATEMENTS = {
  "the parts of a list the call binds": {
    "activity-repository.ts ActivityRepository.dailySessions": 1,
    "agent-review-service.ts AgentReviewService.currentRows": 1,
    "attention-items.ts Overturnable.count": 1,
    "attention-walk.ts AttentionReading.readChoices": 1,
    "knowledge-candidate-overlap.ts resolveStoredOverlaps": 1,
    "knowledge-staleness.ts LATER_ROWS_SQL": 1,
    "projector/knowledge-waiting.ts store": 1,
    "projector/knowledge-waiting.ts store.valueOf": 1,
    "query/calendar-range.ts dayBucketSql": 2,
    "query/page-anchors.ts FILL_SQL": 1,
    "query/session-order.ts sessionsInOrder": 2,
    "query/session-order.ts testedInOrder": 2,
    "query/session-order.ts testedInOrder.seek": 3,
    "query/single-candidate.ts ID_PROJECT_MATCH": 2,
    "related-work-service.ts RelatedWorkService.sharedBounds": 4,
    "search-repository.ts SearchRepository.weightedKnowledgeRows": 1,
    "search-repository.ts WANTED_PATHS": 1,
    "server-facts.ts insertServerFacts": 1,
    "timeline-repository.ts TimelineRepository.totals": 1,
  },
  "a guarded expression of its file stands around it or is what it is given": {
    "agent-verdicts.ts takenOver": 1,
    "knowledge-candidate-backlog.ts loadUncoveredBacklogSessions": 2,
    "knowledge-history-pages.ts changedValuesSql": 2,
    "project-data-overwritten.ts heldInNotes": 1,
    "project-data-overwritten.ts hideInTextHistory": 1,
    "query/decision-follow-up.ts answerOf": 1,
    "query/decision-follow-up.ts partsOf": 1,
    "session-receipt.ts changedFilesDifferSql.onlyIn": 2,
    "session-text-predicate.ts SUMMARY_LINES_SQL": 2,
  },
  "the expression itself": {
    "stored-cell-sql.ts at": 1,
    "stored-cell-sql.ts caseSql": 3,
    "stored-cell-sql.ts firstEntriesSql": 2,
    "stored-cell-sql.ts insideSql": 4,
    "stored-cell-sql.ts needsRowSql": 1,
  },
  "an index holds the expression, so it names no cell: it gives no state where the text cannot be read, and readers ask `storedCaseSql` beside it":
    {
      "query/session-index-sql.ts readVerificationStateSql": 1,
      "query/session-index-sql.ts stateOfStatusSql": 1,
      "query/session-index-sql.ts verificationStateSql": 2,
    },
  "the version of a row, whose reader and triggers are `row-versions.ts`": {
    "row-versions.ts NEXT_VERSION_SQL": 3,
    "row-versions.ts readableVersionSql": 2,
  },
  "a tool of the times in stored lists: it leaves out an element it cannot read and changes no text": {
    "stored-times.ts jsonFieldValuesSql": 5,
  },
  "a deletion takes its own entries out of an import's record, and leaves a record that is no JSON": {
    "project-data-unreadable-cells.ts forgetReplacedCells": 1,
  },
};

const listed = (groups: Record<string, Record<string, number>>) =>
  Object.fromEntries(Object.values(groups).flatMap((group) => Object.entries(group)));
const found = scanDirectReads(sources);
const probe = (text: string) => {
  const { parse, sql } = scanDirectReads([{ file: "packages/storage/src/zz-probe.ts", text }]);
  return { parse: [...parse.keys()], sql: [...sql.keys()] };
};

describe("reads of a stored column beside its cell", () => {
  it("are none: every JSON.parse is listed with why its text is no stored cell", () => {
    expect(Object.fromEntries(found.parse)).toEqual(listed(PARSES));
  });

  it("are none in SQL: every statement asks whether the text reads, or is listed with why it needs not", () => {
    // A migration runs once; `damaged-cell-upgrade.test.ts` runs each over every damaged cell.
    const statements = [...found.sql].filter(([key]) => !key.startsWith("schema-migrations.ts "));
    expect(Object.fromEntries(statements)).toEqual(listed(STATEMENTS));
  });

  it.each([
    ["a parse", "const tags = (row: any) => JSON.parse(row.tags_json);", { parse: ["zz-probe.ts tags"], sql: [] }],
    ["a column", 'const SQL = "FROM json_each(s.changed_files_json)";', { parse: [], sql: ["zz-probe.ts SQL"] }],
    ["an operator", "const SQL = \"s.verification_json ->> '$.status'\";", { parse: [], sql: ["zz-probe.ts SQL"] }],
    ["a given name", "const a = (c: string) => `json_type(${c})`;", { parse: [], sql: ["zz-probe.ts a"] }],
    ["a bound list", 'const SQL = "IN (SELECT value FROM json_each(?))";', { parse: [], sql: [] }],
    ["a guarded column", "const a = (c: string) => `json_each(${storedEntriesSql(c, CELL)})`;", { parse: [], sql: [] }],
  ])("sees %s", (_name, text, expected) => {
    expect(probe(text)).toEqual(expected);
  });
});
