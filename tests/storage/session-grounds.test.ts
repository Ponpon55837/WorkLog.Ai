// Every column that names a Session is either grounds for something said, and then a read says so once the Session no
// longer stands, or it is not, for a reason. A new column is red until it is put on one side.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, it } from "vitest";
import { initializeWorkIntelligenceDatabase } from "../../packages/storage/src/database-initialization.js";
import { PROJECT_DATA_REFERENCES } from "../../packages/storage/src/project-data-references.js";

/** What rests on the Session and which read says that it no longer stands, with the test that shows it. */
interface Grounds {
  says: string;
  told: string;
  shownBy: readonly [file: string, test: string];
  /** Another read that repeats the claim and does not say so, and what was decided about it. */
  untold?: string;
}

const GROUNDS: Record<string, Grounds> = {
  "session_decisions.session_id": {
    says: "The decision was made.",
    told: "The lists of decisions leave it out; `followUp` marks a failed verification.",
    shownBy: ["decision-follow-up", "is not listed once the Session of the decision is voided"],
  },
  "knowledge.session_id": {
    says: "The rule holds.",
    told: "`sourceState` of every read of Knowledge, and `review` when nothing else supports it.",
    shownBy: [
      "knowledge-source-state",
      "waits for a person until the source is restored, and its row is never written",
    ],
  },
  "knowledge_feedback.session_id": {
    says: "The rule was used, or did not hold.",
    told: "A report counts in `lastConfirmedAt` and `review` only while its Session stands (`LIVE_FEEDBACK_SQL`).",
    shownBy: ["knowledge-source-state", "is not supported by a use its own source or another voided Session reported"],
  },
  "knowledge_candidates.session_id": {
    says: "The candidate is worth a person's or an Agent's answer.",
    told: "It is in no list, count or review request until the Session is restored (`SOURCE_ADMITS_SQL`).",
    shownBy: [
      "candidate-source-void",
      "is in no list, count or review request while the source is void, and in each once it is restored or deleted",
    ],
  },
  "outstanding_items.source_session_id": {
    says: "The item is still to be done.",
    told: "The lists of open items leave it out.",
    shownBy: ["outstanding-item-ids", "leaves out items of voided Sessions and of a project that is no longer tracked"],
  },
  "outstanding_item_events.actor_session_id": {
    says: "The item was done, or needed no more, by the word of the Session that closed it.",
    told: "`followUp` of the decision that left the item: unknown with `voided`, or marked `verification_failed`.",
    shownBy: ["decision-follow-up", "is not known to be done once the Session that closed it is voided or deleted"],
    untold:
      "The list of completed items. It keeps the item there with `closedBy`: a void opens no item again (decided), and " +
      "the list says who closed it, not that the work still counts. A mark on it belongs to the change that owns " +
      "outstanding-item-service.ts, with the preview of a void.",
  },
  "outstanding_cleanup_proposal_evidence.session_id": {
    says: "The item a cleanup review closed was done, or needed no more, by all of the Sessions it names together.",
    told: "`followUp`, by how many the proposal was given against how many stand (`GROUP_STANDS_SQL`).",
    shownBy: ["evidence-stands", "does not turn back to done when the voided one is permanently deleted"],
    untold: "The list of completed items, as for `outstanding_item_events.actor_session_id`.",
  },
  "knowledge_page_sources.session_id": {
    says: "The section of the page is right.",
    told: "`needsReview` and `reviewSections` of the page.",
    shownBy: [
      "knowledge-pages",
      "keeps cited-source review warnings through void and restore until a new page version is saved",
    ],
  },
  "report_summaries.source_session_ids_json": {
    says: "The report tells what was done.",
    told: "A read and an export of it name each source that cannot be checked, with `voided`.",
    shownBy: ["report-presentation-sources", "reads, updates and exports, counting the voided source near the end"],
  },
};

const OWN_CONTENT = "A part of the Session itself, read with it: the Session says that it is voided.";
const INDEX = "An index of the Sessions themselves, which its readers join and filter by.";
const REQUEST = "Which Sessions the work was asked for. What comes of it names its own source.";
const POSITION = "How far the Sessions were read, a place in their order. What a page rests on is in its sources.";

const NOT_GROUNDS: Record<string, string> = {
  "work_events.session_id": OWN_CONTENT,
  "raw_snapshots.session_id": OWN_CONTENT,
  "evidence.session_id": OWN_CONTENT,
  "session_verification_updates.session_id": OWN_CONTENT,
  "session_summary_updates.session_id": OWN_CONTENT,
  "session_work_summary_updates.session_id": OWN_CONTENT,
  "session_diagrams.session_id": OWN_CONTENT,
  "void_audit.session_id": "The record of the void itself.",
  "void_audit.target_id": "The record of the void itself.",
  "session_links.session_id": "Says only that two Sessions are connected; each end is told with its own state.",
  "session_links.related_session_id": "The other end of the same link.",
  "knowledge.last_confirmed_session_id":
    "Computed from `knowledge_feedback`, which is the grounds; no answer reads it.",
  "knowledge_pages.checked_through_session_id": POSITION,
  "knowledge_pages.covered_through_session_id": POSITION,
  "knowledge_page_versions.read_from_session_id": POSITION,
  "outstanding_cleanup_request_items.source_session_id": "A copy of the item's own source, which is the grounds.",
  "agent_review_request_items.source_session_id":
    "The source of the decision or candidate that was judged. That row names it too, and is the grounds.",
  "metadata_backfill_requests.source_session_ids_json": REQUEST,
  "knowledge_candidate_requests.source_session_ids_json": REQUEST,
  "report_synthesis_requests.source_session_ids_json": REQUEST,
  "agent_read_audit.session_ids_json": "What an Agent was sent, which stays true.",
  "session_deletion_audit.session_id": "That the Session was permanently deleted, which stays true.",
  "sessions.external_session_id": "The id another program gave the Session, not a row here.",
  "session_path_sets.session_id": INDEX,
  "session_texts.session_id": INDEX,
  "open_sessions.session_id": INDEX,
};

/** The columns the export names a Session by, and every other one whose name says that it holds ids of Sessions. */
function sessionColumns(): string[] {
  const db = new DatabaseSync(":memory:");
  try {
    initializeWorkIntelligenceDatabase(db, ":memory:");
    const named = db
      .prepare(
        `SELECT t.name || '.' || c.name AS place FROM sqlite_schema t, pragma_table_info(t.name) c
         WHERE t.type = 'table' AND c.name LIKE '%session\\_id%' ESCAPE '\\'`,
      )
      .all() as Array<{ place: string }>;
    const referring = PROJECT_DATA_REFERENCES.filter(({ parent }) => parent === "sessions");
    return [
      ...new Set([...named.map(({ place }) => place), ...referring.map(({ table, column }) => `${table}.${column}`)]),
    ].sort();
  } finally {
    db.close();
  }
}

it("puts every column that names a Session on one side", () => {
  expect([...Object.keys(GROUNDS), ...Object.keys(NOT_GROUNDS)].sort()).toEqual(sessionColumns());
});

it.each(Object.entries(GROUNDS))("has a test of what is told where %s no longer stands", (_, { shownBy }) => {
  const [file, title] = shownBy;
  const source = readFileSync(join(import.meta.dirname, `${file}.test.ts`), "utf8");
  expect(source).toContain(`it("${title}"`);
});
