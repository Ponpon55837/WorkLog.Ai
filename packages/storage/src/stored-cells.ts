import {
  AGENT_REVIEW_ITEM_KINDS,
  AGENT_REVIEW_KNOWLEDGE_OUTCOMES,
  AGENT_REVIEW_PAGE_REASONS,
  AGENT_REVIEW_RESULT_OUTCOMES,
  anyCell,
  CHANGED_FILE_SOURCES,
  eitherCell,
  enumCell,
  integerCell,
  KNOWLEDGE_CONVENTION_ACTORS,
  KNOWLEDGE_CONVENTION_PUT_BACKS,
  KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS,
  KNOWLEDGE_KINDS,
  KNOWLEDGE_STATUSES,
  listCell,
  nullableCell,
  objectCell,
  parseVersionVector,
  readInstant,
  recordCell,
  REPORT_SECTION_KEYS,
  textCell,
  trueCell,
  VERIFICATION_STATUSES,
  whereCell,
  type Cell,
  type StoredNameRule,
} from "@work-intelligence/core";

// Nothing here may import `@work-intelligence/schema` (zod): export masks with these shapes, and the backup worker
// loads export on its own. A cell says what an older version could store: a limit on a length or a count is a rule of a
// write, never one of these. stored-cells.test.ts holds each cell to the zod shapes of requests and imports.

const TIME: StoredNameRule = { format: "datetime" };
/** The names of `sessionReferenceSchema` and `storedRecordIdSchema`. */
const REFERENCE: StoredNameRule = { maxLength: 200 };
const RECORD_ID: StoredNameRule = { maxLength: 300 };
const isInstant = (value: number) => !Number.isNaN(new Date(value).valueOf());
const oneOf = (values: readonly string[]): StoredNameRule => ({ oneOf: values });

const texts = listCell(textCell());
const sessionIds = listCell(textCell(REFERENCE));
const plainList = listCell(anyCell());
const plainRecord = recordCell(anyCell());
const counts = recordCell(integerCell);
const versions = whereCell(counts, (value) => parseVersionVector(JSON.stringify(value)) !== undefined);

/** `{}` is a Session without a summary; one section that is not a list of texts makes the whole cell unreadable. */
const workSummary = objectCell(
  {},
  { outcomes: texts, scope: texts, decisions: texts, verification: texts, nextSteps: texts },
);
const verification = objectCell({ status: enumCell(VERIFICATION_STATUSES) }, { summary: textCell(), gaps: texts });
const pageSections = listCell(
  objectCell(
    { heading: textCell({ maxLength: 120 }), content: textCell() },
    { sourceSessionIds: sessionIds, sourcedThrough: anyCell(TIME) },
  ),
);
const reportBlocks = listCell(objectCell({ title: textCell(), detail: textCell(), sourceSessionIds: sessionIds }));
/** Instants in order, at least a start of the period before, one of the period and its end; `reportCalendarIssue` checks more. */
const calendar = whereCell(
  listCell(integerCell),
  (instants) =>
    instants.length >= 3 &&
    instants.every((instant, index) => isInstant(instant) && (index === 0 || instant >= instants[index - 1]!)),
);
const review = objectCell(
  {},
  { at: textCell(TIME), sessionId: textCell(REFERENCE), reason: anyCell(oneOf(["contradicted"])) },
);
const withdrawal = objectCell({
  at: whereCell(textCell(TIME), (value) => readInstant(value).kind === "instant"),
  by: textCell(oneOf(KNOWLEDGE_CONVENTION_ACTORS)),
  reason: textCell(oneOf(KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS)),
});
/** The history shows a snapshot field by field as it is stored, so a part of another type is still a value. */
const loosely = (names: NonNullable<Cell<unknown>["names"]> | null): Cell<unknown> => ({ ...anyCell(), names });
const snapshot = objectCell(
  {},
  {
    id: anyCell(RECORD_ID),
    projectId: anyCell(RECORD_ID),
    sessionId: anyCell(REFERENCE),
    idempotencyKey: anyCell(RECORD_ID),
    kind: anyCell(oneOf(KNOWLEDGE_KINDS)),
    status: anyCell(oneOf(KNOWLEDGE_STATUSES)),
    createdAt: anyCell(TIME),
    updatedAt: anyCell(TIME),
    lastConfirmedAt: anyCell(TIME),
    lastConfirmedSessionId: anyCell(REFERENCE),
    supersedesId: anyCell(RECORD_ID),
    review: loosely(review.names),
    conventionConfirmedAt: anyCell(TIME),
    conventionWithdrawal: loosely(withdrawal.names),
    writer: anyCell(oneOf(KNOWLEDGE_CONVENTION_ACTORS)),
    conventionPutBack: anyCell(oneOf(KNOWLEDGE_CONVENTION_PUT_BACKS)),
    keptSuccessorIds: loosely({ item: { names: RECORD_ID } }),
  },
);
const reviewPages = listCell(
  objectCell({
    slug: textCell(),
    title: textCell(),
    reasons: listCell(anyCell(oneOf(AGENT_REVIEW_PAGE_REASONS))),
  }),
);
const sectionKeys = listCell(textCell(oneOf(REPORT_SECTION_KEYS)));

/** The decisions of a summary alone, for a read that says nothing of the rest of it. */
export const SUMMARY_DECISIONS = objectCell({}, { decisions: texts });

/** A list of changed files as its writers store it. A legacy one may hold other entries: the cell takes those too. */
export const WHOLE_CHANGED_FILES = texts;

/**
 * The shape of every JSON column of the database, by table and column: `{ columns that hold JSON } = { keys here }`.
 * Masking, the type SQL asks for and the TypeScript type are read from it. A cell takes a JSON null only where a column
 * says nothing with one; the columns that say it with `{}` or `[]` do not.
 */
export const CELLS = {
  sessions: {
    work_summary_json: workSummary,
    changed_files_json: plainList,
    changed_files_provenance_json: listCell(
      objectCell(
        { path: textCell(), sources: listCell(textCell(oneOf(CHANGED_FILE_SOURCES))) },
        { references: plainList },
      ),
    ),
    changed_file_changes_json: listCell(objectCell({ path: textCell() }, { previousPath: textCell() })),
    verification_json: nullableCell(verification),
    /** The entry of the call that wrote the row (`readFinalizeCell`). */
    request_fingerprint: nullableCell(objectCell({}, { fingerprint: textCell() })),
    vv: versions,
  },
  work_events: { details_json: anyCell() },
  evidence: { vv: versions },
  session_links: { vv: versions },
  session_decisions: {
    left_json: nullableCell(objectCell({ items: listCell(nullableCell(textCell())) }, { rule: trueCell })),
    vv: versions,
  },
  session_verification_updates: { previous_json: nullableCell(verification), resulting_json: verification },
  session_work_summary_updates: {
    work_summary_json: plainRecord,
    previous_work_summary_json: plainRecord,
    resulting_work_summary_json: plainRecord,
  },
  /** JSON only where `kind` is `architecture`; the other kinds hold the diagram's own language. */
  session_diagrams: { source: plainRecord, vv: versions },
  outstanding_items: { vv: versions },
  knowledge: {
    tags_json: texts,
    references_json: texts,
    applies_to_json: texts,
    review_json: nullableCell(review),
    convention_withdrawal_json: nullableCell(withdrawal),
    vv: versions,
  },
  knowledge_audit: { before_json: nullableCell(snapshot), after_json: snapshot, changed_fields_json: texts },
  knowledge_feedback: { seen_json: texts },
  knowledge_candidate_requests: { source_session_ids_json: texts },
  knowledge_candidates: {
    tags_json: texts,
    references_json: texts,
    applies_to_json: texts,
    overlaps_json: listCell(
      objectCell({
        relation: textCell(),
        type: textCell(),
        id: textCell(),
        status: textCell(),
        score: loosely(null),
      }),
    ),
    vv: versions,
  },
  knowledge_pages: {
    sections_json: pageSections,
    review_basis_json: objectCell({ cited: texts, files: texts, linked: texts }),
    source_marks_json: listCell(objectCell({ k: integerCell, stale: texts })),
    vv: versions,
  },
  knowledge_page_versions: { sections_json: pageSections },
  metadata_backfill_requests: { source_session_ids_json: texts },
  report_synthesis_requests: { source_session_ids_json: texts, calendar_json: calendar },
  report_summaries: {
    themes_json: reportBlocks,
    highlights_json: reportBlocks,
    verification_json: reportBlocks,
    comparison_json: reportBlocks,
    risks_json: reportBlocks,
    decisions_json: reportBlocks,
    next_steps_json: reportBlocks,
    source_session_ids_json: texts,
  },
  report_presentations: {
    state_json: objectCell({
      pinned: sectionKeys,
      hidden: sectionKeys,
      overrides: listCell(
        objectCell({
          section: textCell(oneOf(REPORT_SECTION_KEYS)),
          ordinal: integerCell,
          title: textCell(),
          detail: textCell(),
        }),
      ),
    }),
  },
  agent_review_requests: {
    /** The list with its total, which is no less, or the list alone as versions before 1.8.0 stored it. */
    completion_pages_json: nullableCell(
      eitherCell(
        reviewPages,
        whereCell(objectCell({ total: integerCell, items: reviewPages }), ({ total, items }) => total >= items.length),
      ),
    ),
  },
  agent_review_submissions: {
    results_json: listCell(
      objectCell(
        { itemKind: textCell(oneOf(AGENT_REVIEW_ITEM_KINDS)), itemId: textCell() },
        {
          outcome: anyCell(oneOf(AGENT_REVIEW_RESULT_OUTCOMES)),
          knowledgeOutcome: anyCell(oneOf(AGENT_REVIEW_KNOWLEDGE_OUTCOMES)),
        },
      ),
    ),
  },
  agent_read_audit: { session_ids_json: texts, knowledge_ids_json: texts },
  project_data_import_audits: {
    additions_json: counts,
    skipped_json: counts,
    conflicts_json: counts,
    /** The first format was a list of path counts. */
    remapped_paths_json: eitherCell(plainList, plainRecord),
  },
  project_deletion_audit: { deleted_counts_json: counts },
  session_deletion_audit: { deleted_counts_json: counts },
  knowledge_page_deletion_audit: { deleted_counts_json: counts },
  schema_migrations: { report: objectCell({}, { rewritten: counts }) },
  projection_state: { owed_segments: listCell(integerCell) },
  session_paths: { stored_as: texts },
  knowledge_waiting: { patterns_json: texts },
} as const satisfies Readonly<Record<string, Readonly<Record<string, Cell<unknown>>>>>;

/** The cell of a column named at run time; none for a column that holds no JSON. */
export const cellOf = (table: string, column: string): Cell<unknown> | undefined =>
  (CELLS as Readonly<Record<string, Readonly<Record<string, Cell<unknown>>>>>)[table]?.[column];
