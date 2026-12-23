import type {
  AgentOutstandingItem,
  AgentReviewContextItem,
  KnowledgeRecord,
  MetadataBackfillItem,
  RowForm,
} from "@work-intelligence/core";

// What each list answer may cut from a row wider than an answer (`fitRow`): its lists in the order they are kept, and
// its texts, the one a reader misses least first. Every row that fits is shown as it is.

/** A list row whose texts were cut to fit the answer; the full record has them whole. */
interface CutTexts {
  textTruncated?: true;
}

/** The whole length of each list of a Knowledge record this answer shows a part of. */
interface CutLists {
  tagsCount?: number;
  appliesToCount?: number;
  referencesCount?: number;
}

type AgentBackfillItem = MetadataBackfillItem & CutTexts;
type AgentKnowledgeItem = Omit<KnowledgeRecord, "projectId" | "projectName"> &
  Partial<Pick<KnowledgeRecord, "projectId" | "projectName">> &
  CutTexts &
  CutLists;

/** The row counts its three lists by itself (`changedFilesCount` and the two beside it), so a cut list needs no mark. */
export const BACKFILL_ROW: RowForm<AgentBackfillItem> = {
  lists: [{ key: "changedFiles" }, { key: "changedFileChanges" }, { key: "changedFilesProvenance" }],
  textMarks: { textTruncated: true },
  texts(row, cut) {
    const { verification } = row;
    const summary = verification?.summary === undefined ? undefined : cut(verification.summary);
    const gaps = verification?.gaps?.map(cut);
    return {
      ...row,
      ...(verification && {
        verification: { ...verification, ...(summary !== undefined && { summary }), ...(gaps && { gaps }) },
      }),
      title: cut(row.title),
      projectName: cut(row.projectName),
      textTruncated: true,
    };
  },
};

export const KNOWLEDGE_ROW: RowForm<AgentKnowledgeItem> = {
  lists: [
    { key: "tags", mark: (_row, total) => ({ tagsCount: total }) },
    { key: "appliesTo", mark: (_row, total) => ({ appliesToCount: total }) },
    { key: "references", mark: (_row, total) => ({ referencesCount: total }) },
  ],
  textMarks: { textTruncated: true },
  texts(row, cut) {
    const { possiblyStale } = row;
    return {
      ...row,
      ...(possiblyStale && {
        possiblyStale: {
          ...possiblyStale,
          paths: possiblyStale.paths.map(cut),
          sessionTitle: cut(possiblyStale.sessionTitle),
        },
      }),
      body: cut(row.body),
      title: cut(row.title),
      ...(row.projectName !== undefined && { projectName: cut(row.projectName) }),
      textTruncated: true,
    };
  },
};

export const OUTSTANDING_ROW: RowForm<AgentOutstandingItem> = {
  lists: [],
  textMarks: { textTruncated: true },
  texts: (row, cut) => ({
    ...row,
    text: cut(row.text),
    sourceSessionTitle: cut(row.sourceSessionTitle),
    ...("projectName" in row && { projectName: cut(row.projectName) }),
    textTruncated: true,
  }),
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
  textMarks: { textTruncated: true, titleTruncated: true, bodyTruncated: true, rationaleTruncated: true },
  texts(row, cut) {
    const cutField = (key: "rationale" | "body" | "text" | "title") => {
      const text = row[key];
      if (text === undefined) return {};
      const shown = cut(text);
      return shown === text ? {} : { [key]: shown, [`${key}Truncated`]: true };
    };
    return { ...row, ...cutField("rationale"), ...cutField("body"), ...cutField("text"), ...cutField("title") };
  },
};
