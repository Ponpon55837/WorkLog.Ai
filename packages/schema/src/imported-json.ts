import {
  MAX_STORED_APPLIES_TO_ENTRIES,
  MAX_STORED_APPLIES_TO_ENTRY_LENGTH,
  readInstant,
} from "@work-intelligence/core";
import { z } from "zod";

// What the readers of each stored JSON column need of it, for an import:
//
//   written(v, c) ⊆ shape(c) ⊆ readable(c)   for every version v and column c
//
// An import refuses nothing any version wrote, so these are wider than the `stored…Schema` of the same columns: no
// length (masking may lengthen a text), no set of names (a retired status still reads), no refusal of a further key.
// Every restriction names a reader that fails without it, or that would show the value as absent; a part no reader
// needs is not restricted. An optional part may be null. A column whose JSON `null` says nothing has it stored as SQL
// NULL before the check (`withoutJsonNulls`). The columns that say nothing with `{}` or `[]` are still taken with a
// `null` here, though readers cannot read it (`CELLS`), until an import takes a cell nobody can read.

const text = z.string();
const anyList = z.array(z.unknown());

/** Entries: `pathLikeWords`, `parseStringArray` of the search and the source list of `ReportPresentationService.base`. */
export const importedTextListSchema = z.array(text);

/** `sessions.changed_files_json`: `parseChangedFiles` keeps the texts of any list, and reads anything else as no file. */
export const importedChangedFilesSchema = anyList.nullable();

/** `path` and `references`: `mergeChangedFiles`; `sources`: that and the labels of `ChangedFileList.vue`. */
export const importedChangedFilesProvenanceSchema = z
  .array(z.looseObject({ path: text, sources: importedTextListSchema, references: anyList.nullish() }))
  .nullable();

/** Both paths: `renameEnds`, which reads a change without them as no path. */
export const importedChangedFileChangesSchema = z
  .array(z.looseObject({ path: text, previousPath: text.nullish() }))
  .nullable();

const summarySectionSchema = importedTextListSchema.nullish();
/** `parseWorkSummarySections` reads any other section as missing. `{}` is a Session without a summary. */
export const importedWorkSummarySchema = z
  .looseObject({
    outcomes: summarySectionSchema,
    scope: summarySectionSchema,
    decisions: summarySectionSchema,
    verification: summarySectionSchema,
    nextSteps: summarySectionSchema,
  })
  .nullable();

/** The request as sent, in any version's form: `readUpdateLogEntry` hashes it, or reads its own mark in an object. */
export const importedUpdateLogCellSchema = z.record(z.string(), z.unknown()).nullable();

/** `status`: `getVerificationFollowUp`; `summary`: the editor's `useSessionEditor`; `gaps`: that and the search. */
export const importedVerificationSchema = z.looseObject({
  status: text,
  summary: text.nullish(),
  gaps: importedTextListSchema.nullish(),
});

/** Both bounds: `storedAppliesTo`, which loads no longer list. */
export const importedAppliesToSchema = z
  .array(text.max(MAX_STORED_APPLIES_TO_ENTRY_LENGTH))
  .max(MAX_STORED_APPLIES_TO_ENTRIES);

/** Only `reportsOfColumns` reads the file's value, to make the usage reports the stored one is computed from. */
export const importedKnowledgeReviewSchema = z.looseObject({ at: text.nullish(), sessionId: text.nullish() });

/** `session_decisions.left_json`: a null item is a part of the decision nobody spoke for. */
export const importedDecisionLeftSchema = z.looseObject({
  items: z.array(text.nullable()),
  rule: z.literal(true).optional(),
});

/** The sentence of `KnowledgeRow.vue` names all three, and shows `at` as a time. */
export const importedConventionWithdrawalSchema = z.looseObject({
  at: text.refine((value) => readInstant(value).kind === "instant"),
  by: text,
  reason: text,
});

/** The history shows a snapshot field by field as it is stored; `toKnowledgeAudit` would show a list as an empty one. */
export const importedKnowledgeSnapshotSchema = z.record(z.string(), z.unknown());

/** Texts: `changedSectionHeadings`, the search and `KnowledgePagePanel.vue`; Sessions: every reader of a page's sources. */
export const importedKnowledgePageSectionsSchema = z.array(
  z.looseObject({ heading: text, content: text, sourceSessionIds: importedTextListSchema.nullish() }),
);

/** `ReportPresentationService.base` checks every part again before it shows a report. */
export const importedReportBlocksSchema = z.array(
  z.looseObject({ title: text, detail: text, sourceSessionIds: importedTextListSchema }),
);

const agentReviewPagesSchema = z.array(z.looseObject({ slug: text, title: text, reasons: anyList }));

/** `parseStoredPages` reads any other value as not stored. A version before 1.8.0 stored the list alone. */
export const importedAgentReviewPagesSchema = z.union([
  agentReviewPagesSchema,
  z.looseObject({ total: z.int(), items: agentReviewPagesSchema }).refine(({ total, items }) => total >= items.length),
]);

/** `matchVerdicts` of the MCP receipt finds a verdict's result by both. */
export const importedAgentReviewResultsSchema = z.array(z.looseObject({ itemKind: text, itemId: text }));
