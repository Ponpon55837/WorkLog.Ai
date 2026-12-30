/*
 * What each registered write of an Agent changes beside the row it names, and who says so:
 *
 *   asks     the request itself names it
 *   always   it follows from the request alone            ⟹ one sentence of the contract says it
 *   depends  it follows from what is stored at the time   ⟹ a field of the receipt says it (DEPENDS)
 *
 * A change is `table: "+ - column …"`: rows added, rows removed, columns that moved.
 */
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { Answered as Receipt } from "./entry-computer.js";
import { DERIVED, diagramInput, reportOf, type WriteEntry, type WriteWorld, PROJECT_TEXT } from "./write-world.js";
import { KNOWLEDGE_WRITES, REQUEST_WRITES, SESSION_WRITES } from "./mcp-write-entries.js";

export type Changes = Readonly<Record<string, string>>;

/** The row's own clocks and counters, and derived tables of the projects. */
const CLOCKS =
  /^((content_)?updated_at|(change|content)_seq|vv|receipt_revision|(state_)?changed_at|request_fingerprint|.*_provenance_json|changed_files_confirmed)$/u;
/** Kept of every write, as its own history: the audit is of what the row beside it says. */
const HISTORY =
  /^(projects|open_sessions|session_path_sets|void_audit|knowledge_audit|outstanding_item_events|session_(summary|work_summary|verification)_updates|agent_review_submissions|outstanding_cleanup_submissions)$/u;

type Rows = ReadonlyMap<string, Record<string, unknown>>;

/** Every row that is neither derived nor a log, by table and key. */
export function rowsOf(db: DatabaseSync): ReadonlyMap<string, Rows> {
  const tables = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'")
    .all() as Array<{ name: string }>;
  const kept = tables.filter(({ name }) => !DERIVED.test(name) && !HISTORY.test(name) && !name.startsWith("sqlite_"));
  return new Map(
    kept.map(({ name }) => {
      const key = db.prepare("SELECT name FROM pragma_table_info(?) WHERE pk > 0 ORDER BY pk").all(name);
      const rows = db.prepare(`SELECT * FROM "${name}"`).all() as Array<Record<string, unknown>>;
      return [name, new Map(rows.map((row) => [JSON.stringify(key.map((column) => row[String(column.name)])), row]))];
    }),
  );
}

/** What moved between two readings, as `table.column`, `table +` and `table -`. */
export function changesBetween(before: ReadonlyMap<string, Rows>, after: ReadonlyMap<string, Rows>): string[] {
  const found = new Set<string>();
  for (const [table, rows] of after) {
    const old = before.get(table)!;
    for (const [key, row] of rows) {
      const was = old.get(key);
      if (!was) found.add(`${table} +`);
      else
        for (const column of Object.keys(row))
          if (row[column] !== was[column] && !CLOCKS.test(column)) found.add(`${table} ${column}`);
    }
    if ([...old.keys()].some((key) => !rows.has(key))) found.add(`${table} -`);
  }
  return [...found].sort();
}

export const unitsOf = (changes: Changes): string[] =>
  Object.entries(changes).flatMap(([table, parts]) => parts.split(" ").map((part) => `${table} ${part}`));

const sections = { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] };
const start = (w: WriteWorld, more: object = {}) => ({
  projectRoot: w.root,
  idempotencyKey: "start",
  title: "Agent title",
  summary: "Agent summary",
  changedFiles: [],
  verification: { status: "in_progress" as const },
  workSummary: sections,
  ...more,
});
const finalized = (w: WriteWorld, input: object): string => {
  const saved = w.user.finalizeSession(input as never);
  if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  return saved.session.id;
};
/** What an Agent copies from a read of Knowledge a person confirmed. */
const reviewed = ({ user, root }: WriteWorld, knowledgeId: string) => {
  const read = user.getKnowledgeHistory({ projectRoot: root, knowledgeId, view: "current" });
  if (read.outcome !== "knowledge_current") throw new Error(read.outcome);
  return { seen: read.seen, reason: "Read." };
};
const started: WriteEntry["given"] = (w) => ({ id: finalized(w, start(w)) });
const completes: WriteEntry = {
  given: started,
  input: (w) =>
    start(w, {
      title: "Done title",
      summary: "Done summary",
      workSummary: { ...sections, outcomes: ["Done"] },
      verification: { status: "passed" },
    }),
};
const released: WriteEntry["given"] = ({ user, ids }) => void user.cancelOutstandingCleanupRequest(ids.cleanup!);
const linked: WriteEntry["given"] = ({ user, ids }) =>
  void user.linkSessions(
    { sessionId: ids.first!, relatedSessionId: ids.second!, relation: "related", linked: true },
    "agent",
  );

/** The registered entries, and those that ask for what the first leave out. */
export const ENTRIES: Readonly<Record<string, WriteEntry>> = {
  ...SESSION_WRITES,
  ...KNOWLEDGE_WRITES,
  ...REQUEST_WRITES,
  "work_finalize_session that completes a start record": completes,
  "work_finalize_session that names items, Sessions and Knowledge": {
    given: released,
    input: (w) =>
      start(w, {
        verification: { status: "passed" },
        workSummary: { ...sections, decisions: ["Chosen"], nextSteps: ["Instead"] },
        resolvedOutstandingItemIds: [w.ids.item],
        relatedSessionIds: [w.ids.second],
        appliedKnowledgeIds: [w.ids.rule],
        diagrams: [diagramInput("Map")],
      }),
  },
  "work_finalize_session with a handoff": { input: (w) => start(w, { handoffContent: "Done." }) },
  "work_update_session_metadata of times, Git and Knowledge": {
    input: ({ ids }) => ({
      sessionId: ids.first,
      startedAt: "2026-09-20T10:00:00.000Z",
      completedAt: "2026-09-20T11:00:00.000Z",
      appliedKnowledgeIds: [ids.rule],
    }),
  },
  "work_update_session_work_summary that takes items off and changes the decisions": {
    given: released,
    input: ({ ids }) => ({
      sessionId: ids.first,
      idempotencyKey: "off",
      mode: "patch",
      workSummary: { decisions: ["Another"], nextSteps: ["New step"] },
    }),
  },
  "work_link_sessions with another relation": {
    given: linked,
    input: ({ ids }) => ({
      sessionId: ids.second,
      relatedSessionId: ids.first,
      relation: "continues",
      linked: true,
    }),
  },
  "work_link_sessions that unlinks": {
    given: linked,
    input: ({ ids }) => ({ sessionId: ids.first, relatedSessionId: ids.second, linked: false }),
  },
  "work_record_knowledge that supersedes": {
    input: ({ root, ids }) => ({
      projectRoot: root,
      idempotencyKey: "new rule",
      kind: "decision",
      title: "Another rule",
      body: "Synthetic.",
      supersedesId: ids.rule,
    }),
  },
  "work_update_knowledge that archives": {
    input: ({ root, ids }) => ({ projectRoot: root, knowledgeId: ids.rule, status: "archived" }),
  },
};

interface Registered {
  readonly asks?: Changes;
  /** The sentence of the contract, and what it says. */
  readonly always?: Readonly<Record<string, Changes>>;
}

const PROCESSING = "Start processing";
const ADVANCES = "advances a pending request to processing";

export const REGISTER: Readonly<Record<string, Registered>> = {
  work_finalize_session: {
    asks: {
      sessions: "+ title summary work_summary_json started_at completed_at verification_json agent_client",
      work_events: "+ -",
      outstanding_items: "+ status",
      session_decisions: "+",
      session_diagrams: "+",
      session_links: "+",
      knowledge_feedback: "+",
      raw_snapshots: "+",
    },
  },
  work_update_session_metadata: {
    asks: {
      sessions: "changed_files_json verification_json started_at completed_at",
      knowledge_feedback: "+",
    },
    always: { "a startedAt or completedAt correction is kept as a note event on the Session": { work_events: "+" } },
  },
  work_update_session_summary: { asks: { sessions: "summary" } },
  work_update_session_title: {
    asks: { sessions: "title" },
    always: { "The previous title is kept as a note event on the Session": { work_events: "+" } },
  },
  work_update_session_work_summary: {
    asks: {
      sessions: "work_summary_json",
      outstanding_items: "+ position",
      session_decisions: "+ position retired_at",
    },
    always: {
      "An item taken off nextSteps is stored as not_needed": { outstanding_items: "status retired_at" },
    },
  },
  work_void_session: { asks: { sessions: "voided_at void_reason" } },
  work_link_sessions: {
    asks: { session_links: "+" },
    always: {
      "a relation you send replaces it, linked: false removes it": {
        session_links: "session_id related_session_id relation removed_at",
      },
    },
  },
  work_void_evidence: { asks: { evidence: "voided_at void_reason" } },
  work_attach_evidence: { asks: { evidence: "+" } },
  work_attach_diagram: { asks: { session_diagrams: "+" } },
  work_import_handoffs: {
    asks: { sessions: "+", work_events: "+" },
    always: { "snapshots are kept": { raw_snapshots: "+" } },
  },
  work_record_knowledge: {
    asks: { knowledge: "+" },
    always: { "set supersedesId to archive the older Knowledge it replaces": { knowledge: "status" } },
  },
  work_update_knowledge: { asks: { knowledge: "title status" } },
  work_request_knowledge_candidates: { asks: { knowledge_candidate_requests: "+" } },
  work_get_knowledge_candidate_context: {
    always: { [PROCESSING]: { knowledge_candidate_requests: "status started_at" } },
  },
  work_submit_knowledge_candidates: {
    asks: { knowledge_candidates: "+" },
    always: {
      "Submit proposed Knowledge for a request and complete it": {
        knowledge_candidate_requests: "status completed_at candidate_count",
      },
    },
  },
  work_request_knowledge_page_update: {
    asks: { knowledge_page_update_requests: "+" },
    always: { "creating it if needed": { knowledge_pages: "+" } },
  },
  work_save_knowledge_page: {
    asks: { knowledge_pages: "sections_json version sourced_through", knowledge_page_versions: "+" },
  },
  work_mark_knowledge_page_checked: {
    asks: {
      knowledge_pages:
        "checked_through_session_id covered_through_completed_at covered_through_session_id reviewed_through_revision review_basis_json",
    },
    always: {
      "it also answers the update requests that read showed": { knowledge_page_update_requests: "answered_by" },
    },
  },
  work_request_agent_review: { asks: { agent_review_requests: "+", agent_review_request_items: "+" } },
  work_get_agent_review_context: { always: { [PROCESSING]: { agent_review_requests: "status started_at" } } },
  work_submit_agent_review_verdicts: {
    asks: {
      agent_review_requests: "status started_at completed_at",
      agent_review_request_items: "submission_id verdict outcome reason knowledge_id decided_at decision_sequence",
      session_decisions: "review_status reviewed_at knowledge_id reviewed_by review_reason review_request_id",
    },
    always: { "promote, accept and supersede create Knowledge": { knowledge: "+" } },
  },
  work_request_report_synthesis: { asks: { report_synthesis_requests: "+" } },
  work_get_report_context: {
    always: { [ADVANCES]: { report_synthesis_requests: "status started_at read_revision" } },
  },
  work_save_report_summary: {
    asks: { report_summaries: "+", report_synthesis_requests: "status completed_at" },
  },
  work_retry_report_synthesis: {
    asks: { report_synthesis_requests: "+" },
    always: { "keeping the previous attempt as history": { report_synthesis_requests: "completed_at failure_reason" } },
  },
  work_cancel_report_synthesis: { asks: { report_synthesis_requests: "status completed_at failure_reason" } },
  work_request_metadata_backfill: { asks: { metadata_backfill_requests: "+" } },
  work_get_metadata_backfill_context: {
    always: { [ADVANCES]: { metadata_backfill_requests: "status started_at" } },
  },
  work_apply_metadata_backfill: {
    asks: { sessions: "changed_files_json verification_json", metadata_backfill_requests: "status started_at" },
  },
  work_cancel_metadata_backfill: { asks: { metadata_backfill_requests: "status completed_at failure_reason" } },
  work_request_outstanding_cleanup: {
    asks: { outstanding_cleanup_requests: "+", outstanding_cleanup_request_items: "+" },
  },
  work_submit_outstanding_cleanup_proposals: {
    asks: {
      outstanding_cleanup_request_items: "examined_submission_id",
      outstanding_cleanup_proposals: "+",
      outstanding_cleanup_proposal_evidence: "+",
    },
    always: { "each verdict changes the item status": { outstanding_items: "status" } },
  },
  work_resolve_outstanding_items: { asks: { outstanding_items: "status" } },
};

/** A state of the world a write meets, and what the write then does that its request does not show. */
export interface Dependent {
  readonly entry: WriteEntry;
  /** Makes the state; without it the same call neither does nor tells it. */
  readonly present: (w: WriteWorld) => void;
  /** Whether it was done, read from what is stored. */
  readonly done: (w: WriteWorld) => boolean;
  /** Where the receipt says it. */
  readonly told: (receipt: Receipt) => boolean;
  /** What only this state makes the write change. */
  readonly changes?: Changes;
}

const noted =
  (code: string): Dependent["told"] =>
  ({ notes }) =>
    (notes?.items as Receipt[] | undefined)?.some((note) => note.code === code) === true;
const warned: Dependent["told"] = ({ warnings }) => JSON.stringify(warnings ?? null).includes("convention_withdrawn");
const one = (w: WriteWorld, sql: string, ...values: string[]) => w.user.databaseHandle.prepare(sql).get(...values);

const PERSON = "Words of a person";
/** The person writes over the title, the summary, a section and the verification of the Session. */
const edits =
  (id: (w: WriteWorld) => string): Dependent["present"] =>
  (w) => {
    const session = w.user.getSessionById(id(w))!;
    const saved = w.user.saveSessionEdits(
      {
        sessionId: session.id,
        idempotencyKey: "person",
        baseVersion: session.writeRevision!,
        title: PERSON,
        summary: PERSON,
        workSummary: { outcomes: [PERSON] },
        verification: { status: session.verification?.status ?? "not_run", summary: PERSON },
      },
      "web",
    );
    if (saved.outcome !== "session_edits_saved") throw new Error(saved.outcome);
  };
const first = ({ ids }: WriteWorld) => ids.first!;
const TEXT: Pick<Dependent, "done" | "told"> = {
  done: (w) =>
    [
      "SELECT 1 FROM work_events WHERE details_json LIKE ?",
      "SELECT 1 FROM session_verification_updates WHERE previous_json LIKE ?",
    ].some((sql) => one(w, sql, `%${PERSON}%`) !== undefined),
  told: (receipt) => noted("text_replaced")(receipt) && receipt.replaced !== undefined,
};

const isConvention: Dependent["present"] = ({ user, root, ids }) =>
  void user.setKnowledgeConvention({ projectRoot: root, knowledgeId: ids.rule!, confirmed: true });
const withdrawn: Dependent["done"] = (w) =>
  one(
    w,
    "SELECT 1 FROM knowledge WHERE id = ? AND convention_confirmed_at IS NULL AND convention_withdrawal_json IS NOT NULL",
    w.ids.rule!,
  ) !== undefined;
const UNMARKED: Changes = { knowledge: "convention_confirmed_at convention_withdrawal_json" };
/** The review the request must then send is kept as one. */
const UNMARKED_REVIEWED: Changes = { ...UNMARKED, agent_review_requests: "+", agent_review_request_items: "+" };
const doubted: Dependent["present"] = (w) => {
  isConvention(w);
  contradicts(w, w.ids.first!);
};
function contradicts({ user, ids }: WriteWorld, sessionId: string): void {
  user.updateSessionMetadata({ sessionId, contradictedKnowledgeIds: [ids.rule!] });
}

const STEP = "A step of a person";
/** The person adds a step to the Session's list in the Web. */
const adds =
  (id: (w: WriteWorld) => string): Dependent["present"] =>
  (w) => {
    const { workSummary, writeRevision } = w.user.getSessionById(id(w))!;
    const nextSteps = [...workSummary!.nextSteps, STEP];
    w.user.saveSessionEdits(
      { sessionId: id(w), idempotencyKey: "step", baseVersion: writeRevision!, workSummary: { nextSteps } },
      "web",
    );
  };
/** The step left the list and waits on, for the reason the note says. */
const held = (step: string, code: string): Pick<Dependent, "done" | "told"> => ({
  done: (w) =>
    one(
      w,
      "SELECT 1 FROM outstanding_items i JOIN sessions s ON s.id = i.source_session_id WHERE i.text = ? AND i.status = 'pending' AND s.work_summary_json NOT LIKE '%' || i.text || '%'",
      step,
    ) !== undefined,
  told: noted(code),
});
const HELD = held(STEP, "held_by_user");

const voids =
  (id: (w: WriteWorld) => string): Dependent["present"] =>
  (w) =>
    void w.user.setSessionVoid({ sessionId: id(w), voided: true, reason: "Synthetic." });
const VOIDED: Pick<Dependent, "done" | "told"> = {
  done: (w) => one(w, "SELECT 1 FROM sessions WHERE voided_at IS NOT NULL") !== undefined,
  told: noted("voided"),
};
/** Each write of the Session that goes through while it is voided. */
const whileVoided = (entry: WriteEntry, id = first): Dependent => ({ entry, present: voids(id), ...VOIDED });

const HANDOFF = "handoff.md";
const handoffOf =
  (text: string): Dependent["present"] =>
  ({ root }) =>
    writeFileSync(join(root, HANDOFF), text, "utf8");
/** Text whose masking takes so many passes that the whole of it is masked; put together here, it is no credential. */
const MASKED_WHOLE = `x://u:${["AI", "za-"].join("").repeat(25_600)}`;

const startRecord = ({ found }: WriteWorld) => found.id!;
const gap = ({ ids }: WriteWorld) => ids.gap!;

/** Named by the operation, then the state. */
export const DEPENDS: Readonly<Record<string, Dependent>> = {
  "work_finalize_session over a person's text": { entry: completes, present: edits(startRecord), ...TEXT },
  "work_update_session_metadata over a person's text": {
    entry: SESSION_WRITES.work_update_session_metadata!,
    present: edits(first),
    ...TEXT,
  },
  "work_update_session_summary over a person's text": {
    entry: SESSION_WRITES.work_update_session_summary!,
    present: edits(first),
    ...TEXT,
    changes: { work_events: "+" },
  },
  "work_update_session_title over a person's text": {
    entry: SESSION_WRITES.work_update_session_title!,
    present: edits(first),
    ...TEXT,
  },
  "work_update_session_work_summary over a person's text": {
    entry: SESSION_WRITES.work_update_session_work_summary!,
    present: edits(first),
    ...TEXT,
    changes: { work_events: "+" },
  },
  "work_apply_metadata_backfill over a person's text": {
    entry: REQUEST_WRITES.work_apply_metadata_backfill!,
    present: edits(gap),
    ...TEXT,
  },

  "work_finalize_session that contradicts a convention": {
    entry: {
      input: (w) => start(w, { verification: { status: "passed" }, contradictedKnowledgeIds: [w.ids.rule] }),
    },
    present: isConvention,
    done: withdrawn,
    told: noted("convention_withdrawn"),
    changes: UNMARKED,
  },
  "work_update_session_metadata that contradicts a convention": {
    entry: { input: ({ ids }) => ({ sessionId: ids.first, contradictedKnowledgeIds: [ids.rule] }) },
    present: isConvention,
    done: withdrawn,
    told: noted("convention_withdrawn"),
    changes: UNMARKED,
  },
  "work_record_knowledge that supersedes a convention": {
    entry: {
      input: (w) => ({
        ...ENTRIES["work_record_knowledge that supersedes"]!.input(w),
        review: reviewed(w, w.ids.rule!),
      }),
    },
    present: isConvention,
    done: withdrawn,
    told: warned,
    changes: UNMARKED_REVIEWED,
  },
  "work_update_knowledge that archives a convention": {
    entry: {
      input: (w) => ({
        ...ENTRIES["work_update_knowledge that archives"]!.input(w),
        review: reviewed(w, w.ids.rule!),
      }),
    },
    present: isConvention,
    done: withdrawn,
    told: warned,
    changes: UNMARKED_REVIEWED,
  },
  "work_update_session_metadata that takes a contradiction back": {
    entry: { input: ({ ids }) => ({ sessionId: ids.first, appliedKnowledgeIds: [ids.rule] }) },
    present: doubted,
    done: withdrawn,
    told: noted("convention_stays_withdrawn"),
    changes: { knowledge_feedback: "reversed_at" },
  },
  "work_void_session of one that contradicted a convention": {
    entry: SESSION_WRITES.work_void_session!,
    present: (w) => {
      isConvention(w);
      contradicts(w, w.ids.second!);
    },
    done: withdrawn,
    told: noted("convention_stays_withdrawn"),
  },

  "work_finalize_session without a step the person added": {
    entry: completes,
    present: adds(startRecord),
    ...HELD,
    changes: { outstanding_items: "retired_at" },
  },
  "work_update_session_work_summary without a step the person added": {
    entry: ENTRIES["work_update_session_work_summary that takes items off and changes the decisions"]!,
    present: adds(first),
    ...HELD,
    changes: { work_events: "+" },
  },
  "work_update_session_work_summary without a step that waits for a review": {
    entry: ENTRIES["work_update_session_work_summary that takes items off and changes the decisions"]!,
    present: ({ user, root }) => void user.requestOutstandingCleanup({ projectRoot: root, idempotencyKey: "again" }),
    ...held(`Paint the ${PROJECT_TEXT}`, "held_for_review"),
  },
  "work_request_knowledge_page_update of a page that is here": {
    entry: KNOWLEDGE_WRITES.work_request_knowledge_page_update!,
    present: ({ user, root }) =>
      void user.requestKnowledgePageUpdate(
        { projectRoot: root, slug: "sheds", title: PERSON, question: "Which?" },
        "web",
      ),
    done: (w) => one(w, "SELECT 1 FROM knowledge_pages WHERE title = ?", PERSON) !== undefined,
    told: (receipt) => noted("page_text_stays")(receipt) && receipt.notChanged.join() === "title",
  },
  "work_update_knowledge over a person's text": {
    entry: KNOWLEDGE_WRITES.work_update_knowledge!,
    present: ({ user, root, ids }) =>
      void user.updateKnowledge({ projectRoot: root, knowledgeId: ids.rule!, title: PERSON }, "user"),
    done: (w) =>
      one(w, "SELECT 1 FROM knowledge_audit WHERE json_extract(before_json, '$.title') = ?", PERSON) !== undefined,
    told: (receipt) =>
      noted("text_replaced")(receipt) && JSON.stringify(receipt.replaced) === '{"items":[{"field":"title"}]}',
  },
  "work_save_knowledge_page over a section the person wrote": {
    entry: KNOWLEDGE_WRITES.work_save_knowledge_page!,
    present: ({ user, ids }) => {
      const sections = [{ heading: "All", content: PERSON, sourceSessionIds: [ids.first!] }];
      const saved = user.updateKnowledgePage({ pageId: ids.page!, sections, baseVersion: 1 });
      if (saved.outcome !== "knowledge_page_updated") throw new Error(saved.outcome);
    },
    done: (w) =>
      one(w, "SELECT 1 FROM knowledge_page_versions WHERE sections_json LIKE ?", `%${PERSON}%`) !== undefined,
    told: noted("earlier_version_text"),
    changes: { knowledge_pages: "last_author" },
  },
  "work_save_report_summary over a version the person wrote in": {
    entry: {
      given: ({ user, projectId }) => {
        const asked = user.createReportSynthesisRequest({ period: "day", projectId });
        if (asked.outcome !== "report_synthesis_request") throw new Error(asked.outcome);
        return { request: asked.request.id };
      },
      input: ({ ids, found }) => reportOf(found.request!, ids.first!),
    },
    present: ({ user, ids }) => {
      const overrides = [{ section: "highlights" as const, ordinal: 0, title: PERSON, detail: PERSON }];
      const state = { pinned: [], hidden: [], overrides };
      const saved = user.updateReportPresentation({ summaryId: ids.summary!, expectedRevision: 0, state });
      if (saved.outcome !== "report_presentation") throw new Error(JSON.stringify(saved));
    },
    done: (w) => one(w, "SELECT 1 FROM report_presentations WHERE state_json LIKE ?", `%${PERSON}%`) !== undefined,
    told: noted("earlier_version_text"),
    changes: { report_summary_replacements: "+" },
  },
  "work_void_session of one that closed an item of another": {
    entry: { given: released, input: SESSION_WRITES.work_void_session!.input },
    present: ({ user, ids }) =>
      void user.resolveOutstandingItems({ sessionId: ids.second!, resolvedOutstandingItemIds: [ids.item!] }),
    done: (w) => one(w, "SELECT 1 FROM outstanding_items WHERE status = 'completed'") !== undefined,
    told: (receipt) => noted("closed_items_stay")(receipt) && receipt.outstandingItems.closed === 1,
  },

  "work_finalize_session with a handoff that is masked whole": {
    entry: { given: handoffOf("Done."), input: (w) => start(w, { handoffPath: HANDOFF }) },
    present: handoffOf(MASKED_WHOLE),
    done: (w) =>
      one(w, "SELECT 1 FROM raw_snapshots WHERE kind = 'handoff' AND content LIKE '[REDACTED:%'") !== undefined,
    told: noted("handoff_masked_whole"),
  },

  "work_finalize_session of a voided start record": whileVoided(completes, startRecord),
  "work_update_session_metadata of a voided Session": whileVoided(SESSION_WRITES.work_update_session_metadata!),
  "work_update_session_summary of a voided Session": whileVoided(SESSION_WRITES.work_update_session_summary!),
  "work_update_session_title of a voided Session": whileVoided(SESSION_WRITES.work_update_session_title!),
  "work_update_session_work_summary of a voided Session": whileVoided(SESSION_WRITES.work_update_session_work_summary!),
  "work_link_sessions of a voided Session": whileVoided(SESSION_WRITES.work_link_sessions!),
  "work_apply_metadata_backfill of a voided Session": whileVoided(REQUEST_WRITES.work_apply_metadata_backfill!, gap),
};
