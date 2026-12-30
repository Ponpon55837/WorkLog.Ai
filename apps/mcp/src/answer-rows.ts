import type {
  AgentReviewContextItem,
  KnowledgeRecord,
  AgentMetadataBackfillItem,
  RowForm,
} from "@work-intelligence/core";

// How each list answer cuts a row wider than an answer (`fitRow`): the lists it shows a prefix of, in the order they
// are kept, and the marks its fields already have. Every text of a row can be cut, so none is listed here; a row that
// fits is shown as it is.

/** The whole length of each list of a Knowledge record this answer shows a part of. */
interface CutLists {
  tagsCount?: number;
  appliesToCount?: number;
  referencesCount?: number;
}

type AgentKnowledgeItem = Omit<KnowledgeRecord, "projectId" | "projectName"> & CutLists;

/** A row without a list to shorten: only its texts are cut. */
export const TEXT_ROW = { lists: [] } as const;

export type BackfillRowItem = Omit<AgentMetadataBackfillItem, "projectId">;

/** The row counts its three lists by itself (`changedFilesCount` and the two beside it), so a cut list needs no mark. */
export const BACKFILL_ROW: RowForm<BackfillRowItem> = {
  lists: [{ key: "changedFiles" }, { key: "changedFileChanges" }, { key: "changedFilesProvenance" }],
};

export const KNOWLEDGE_ROW: RowForm<AgentKnowledgeItem> = {
  lists: [
    { key: "tags", mark: (_row, total) => ({ tagsCount: total }) },
    { key: "appliesTo", mark: (_row, total) => ({ appliesToCount: total }) },
    { key: "references", mark: (_row, total) => ({ referencesCount: total }) },
  ],
};

export const REVIEW_ROW: RowForm<AgentReviewContextItem> = {
  lists: [
    { key: "tags", mark: (_row, total) => ({ tagsCount: total }) },
    { key: "appliesTo", mark: (_row, total) => ({ appliesToCount: total }) },
    { key: "overlaps", mark: (_row, total) => ({ overlapsCount: total }) },
    {
      key: "laterSessions",
      mark: (row, total, shown) => ({ laterSessionsOmitted: (row.laterSessionsOmitted ?? 0) + total - shown }),
    },
    { key: "references", mark: (_row, total) => ({ referencesCount: total }) },
  ],
  textMarks: { title: "titleTruncated", body: "bodyTruncated", rationale: "rationaleTruncated" },
};
