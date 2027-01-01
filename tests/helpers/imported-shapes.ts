import { z } from "zod";
import {
  MAX_STORED_APPLIES_TO_ENTRIES,
  MAX_STORED_APPLIES_TO_ENTRY_LENGTH,
  readInstant,
  VERIFICATION_STATUSES,
  type PROJECT_DATA_EXPORT_COLUMNS,
  type ProjectDataCarriedTable,
} from "../../packages/core/src/index.js";

// What readers need of each stored JSON column, written a second time and by hand, apart from `CELLS`:
//
//   written(v, c) ⊆ shape(c) = readable(c)   for every version v and column c
//
// They are wider than the `stored…Schema` of the same columns: no length (masking may lengthen a text), a set of names
// only where no version had another (a retired status still reads), no refusal of a further key. Every restriction names a
// reader that fails without it, or that would show the value as absent. An optional part may be null. A column whose JSON
// `null` says nothing has it stored as SQL NULL (`withoutJsonNulls`); the columns that say nothing with `{}` or `[]` take
// no `null`.

const text = z.string();
const anyList = z.array(z.unknown());

/** Entries: `pathLikeWords`, `parseStringArray` of the search and the source list of `ReportPresentationService.base`. */
const textListSchema = z.array(text);

/** `sessions.changed_files_json`: `parseChangedFiles` keeps the texts of any list, and reads anything else as no file. */
const changedFilesSchema = anyList;

/** `path` and `references`: `mergeChangedFiles`; `sources`: that and the labels of `ChangedFileList.vue`. */
const changedFilesProvenanceSchema = z.array(
  z.looseObject({ path: text, sources: textListSchema, references: anyList.nullish() }),
);

/** Both paths: `renameEnds`, which reads a change without them as no path. */
const changedFileChangesSchema = z.array(z.looseObject({ path: text, previousPath: text.nullish() }));

const summarySectionSchema = textListSchema.nullish();
/** `parseWorkSummarySections` reads any other section as missing. `{}` is a Session without a summary. */
const workSummarySchema = z.looseObject({
  outcomes: summarySectionSchema,
  scope: summarySectionSchema,
  decisions: summarySectionSchema,
  verification: summarySectionSchema,
  nextSteps: summarySectionSchema,
});

/** The request as sent, in any version's form: `readUpdateLogEntry` hashes it, or reads its own mark in an object. */
const updateLogCellSchema = z.record(z.string(), z.unknown());

/**
 * `status`: `verificationStateSql`, which would say of another text that none was given; no version wrote another one.
 * `summary`: the editor's `useSessionEditor`; `gaps`: that and the search.
 */
const verificationSchema = z.looseObject({
  status: z.enum(VERIFICATION_STATUSES),
  summary: text.nullish(),
  gaps: textListSchema.nullish(),
});

/** Both bounds: `storedAppliesTo`, which loads no longer list. */
const appliesToSchema = z.array(text.max(MAX_STORED_APPLIES_TO_ENTRY_LENGTH)).max(MAX_STORED_APPLIES_TO_ENTRIES);

/** Only `reportsOfColumns` reads the file's value, to make the usage reports the stored one is computed from. */
const knowledgeReviewSchema = z.looseObject({ at: text.nullish(), sessionId: text.nullish() });

/** `session_decisions.left_json`: a null item is a part of the decision nobody spoke for. */
const decisionLeftSchema = z.looseObject({
  items: z.array(text.nullable()),
  rule: z.literal(true).optional(),
});

/** The sentence of `KnowledgeRow.vue` names all three, and shows `at` as a time. */
const conventionWithdrawalSchema = z.looseObject({
  at: text.refine((value) => readInstant(value).kind === "instant"),
  by: text,
  reason: text,
});

/** The history shows a snapshot field by field as it is stored; `toKnowledgeAudit` would show a list as an empty one. */
const knowledgeSnapshotSchema = z.record(z.string(), z.unknown());

/** Texts: `changedSectionHeadings`, the search and `KnowledgePagePanel.vue`; Sessions: every reader of a page's sources. */
const knowledgePageSectionsSchema = z.array(
  z.looseObject({ heading: text, content: text, sourceSessionIds: textListSchema.nullish() }),
);

const reviewPageListSchema = z.array(z.looseObject({ slug: text, title: text, reasons: anyList }));

/** `parseStoredPages` reads any other value as not stored. A version before 1.8.0 stored the list alone. */
const agentReviewPagesSchema = z.union([
  reviewPageListSchema,
  z.looseObject({ total: z.int(), items: reviewPageListSchema }).refine(({ total, items }) => total >= items.length),
]);

/** The candidate's note of possible duplicates names all four, and shows a score where it is one. */
const overlapsSchema = z.array(
  z.looseObject({ relation: text, type: text, id: text, status: text, score: z.unknown() }),
);

/** `matchVerdicts` of the MCP receipt finds a verdict's result by both. */
const agentReviewResultsSchema = z.array(z.looseObject({ itemKind: text, itemId: text }));

type JsonColumn<Table extends ProjectDataCarriedTable> = Extract<
  (typeof PROJECT_DATA_EXPORT_COLUMNS)[Table][number],
  `${string}_json`
>;

/** The shape of every JSON column of a file; a column added without one does not compile. */
export const IMPORTED_SHAPES: {
  readonly [Table in ProjectDataCarriedTable as [JsonColumn<Table>] extends [never] ? never : Table]: {
    readonly [Column in JsonColumn<Table>]: z.ZodType;
  };
} = {
  sessions: {
    work_summary_json: workSummarySchema,
    changed_files_json: changedFilesSchema,
    changed_files_provenance_json: changedFilesProvenanceSchema,
    changed_file_changes_json: changedFileChangesSchema,
    verification_json: verificationSchema,
  },
  session_decisions: { left_json: decisionLeftSchema },
  // No reader looks for more than a field of it, and a value without one has none.
  work_events: { details_json: z.unknown() },
  session_verification_updates: { previous_json: verificationSchema, resulting_json: verificationSchema },
  session_work_summary_updates: {
    work_summary_json: updateLogCellSchema,
    previous_work_summary_json: updateLogCellSchema,
    resulting_work_summary_json: updateLogCellSchema,
  },
  knowledge: {
    tags_json: textListSchema,
    references_json: textListSchema,
    applies_to_json: appliesToSchema,
    review_json: knowledgeReviewSchema,
    convention_withdrawal_json: conventionWithdrawalSchema,
  },
  knowledge_pages: { sections_json: knowledgePageSectionsSchema },
  knowledge_page_versions: { sections_json: knowledgePageSectionsSchema },
  knowledge_audit: {
    before_json: knowledgeSnapshotSchema,
    after_json: knowledgeSnapshotSchema,
    changed_fields_json: textListSchema,
  },
  knowledge_feedback: { seen_json: textListSchema },
  knowledge_candidate_requests: { source_session_ids_json: textListSchema },
  knowledge_candidates: {
    tags_json: textListSchema,
    references_json: textListSchema,
    applies_to_json: appliesToSchema,
    overlaps_json: overlapsSchema,
  },
  agent_review_requests: { completion_pages_json: agentReviewPagesSchema },
  agent_review_submissions: { results_json: agentReviewResultsSchema },
};
