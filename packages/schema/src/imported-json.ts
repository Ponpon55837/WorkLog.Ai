import { MAX_STORED_APPLIES_TO_ENTRIES, MAX_STORED_APPLIES_TO_ENTRY_LENGTH } from "@work-intelligence/core";
import { z } from "zod";

// What the readers of each stored JSON column need of it, for an import. An import refuses nothing any version wrote,
// so these are wider than the `stored…Schema` of the same columns: no length (masking may lengthen a text), no set of
// names (a retired status still reads), no refusal of a further key. JSON `null` is taken where the column's readers in
// the storage package read it as absent.

const text = z.string();

export const importedTextListSchema = z.array(text);

/** `sessions.changed_files_json`: the reader keeps the texts of any list, and a list's other entries are stored as sent. */
export const importedChangedFilesSchema = z.array(z.unknown()).nullable();

export const importedChangedFilesProvenanceSchema = z
  .array(z.looseObject({ path: text, sources: importedTextListSchema, references: importedTextListSchema.nullish() }))
  .nullable();

export const importedChangedFileChangesSchema = z
  .array(z.looseObject({ path: text, status: text, previousPath: text.nullish() }))
  .nullable();

const summarySectionSchema = importedTextListSchema.nullish();
/** A work summary or a part of one: a section may be missing, and `{}` is a Session without a summary. */
export const importedWorkSummarySchema = z
  .looseObject({
    outcomes: summarySectionSchema,
    scope: summarySectionSchema,
    decisions: summarySectionSchema,
    verification: summarySectionSchema,
    nextSteps: summarySectionSchema,
  })
  .nullable();

/** A cell of the update log: the request as sent, in any version's form, which its reader only hashes. */
export const importedUpdateLogCellSchema = z.record(z.string(), z.unknown()).nullable();

export const importedVerificationSchema = z.looseObject({
  status: text,
  summary: text.nullish(),
  gaps: importedTextListSchema.optional(),
});

/** Free-form: no reader needs a field of it, and a list reads as details without one. */
export const importedEventDetailsSchema = z.union([z.record(z.string(), z.unknown()), z.array(z.unknown())]).nullable();

export const importedAppliesToSchema = z
  .array(text.max(MAX_STORED_APPLIES_TO_ENTRY_LENGTH))
  .max(MAX_STORED_APPLIES_TO_ENTRIES);

export const importedKnowledgeReviewSchema = z
  .looseObject({ reason: text, at: text, sessionId: text.nullish() })
  .nullable();

export const importedConventionWithdrawalSchema = z.looseObject({ at: text, by: text, reason: text }).nullable();

/** The history shows a field a snapshot lacks as empty, so none is needed; one that is there has its type. */
export const importedKnowledgeSnapshotSchema = z.looseObject({
  title: text.nullish(),
  body: text.nullish(),
  tags: importedTextListSchema.nullish(),
  references: importedTextListSchema.nullish(),
  appliesTo: importedTextListSchema.nullish(),
});

export const importedKnowledgePageSectionsSchema = z.array(
  z.looseObject({ heading: text, content: text, sourceSessionIds: importedTextListSchema.optional() }),
);

export const importedReportBlocksSchema = z.array(
  z.looseObject({ title: text, detail: text, sourceSessionIds: importedTextListSchema }),
);

export const importedAgentReviewPagesSchema = z
  .array(z.looseObject({ slug: text, title: text, reasons: importedTextListSchema }))
  .nullable();

export const importedAgentReviewResultsSchema = z.array(
  z.looseObject({ itemKind: text, itemId: text, outcome: text, knowledgeOutcome: text.nullish() }),
);
