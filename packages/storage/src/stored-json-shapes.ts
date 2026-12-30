import {
  AGENT_REVIEW_ITEM_KINDS,
  AGENT_REVIEW_KNOWLEDGE_OUTCOMES,
  AGENT_REVIEW_PAGE_REASONS,
  AGENT_REVIEW_RESULT_OUTCOMES,
  CHANGED_FILE_SOURCES,
  KNOWLEDGE_CONVENTION_ACTORS,
  KNOWLEDGE_CONVENTION_PUT_BACKS,
  KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS,
  KNOWLEDGE_KINDS,
  KNOWLEDGE_STATUSES,
  REPORT_SECTION_KEYS,
  VERIFICATION_STATUSES,
  type ProjectDataTable,
  type ReportSectionKey,
  type StoredJsonShape,
  type StoredNameRule,
} from "@work-intelligence/core";
import {
  redactJsonText,
  redactStoredText,
  redactStoredValue,
  redactValue,
  type CopiedBlocks,
  type RedactedText,
  type RedactedValue,
  type StoredShape,
} from "./secret-redaction.js";

// Nothing here may import `@work-intelligence/schema` (zod): export masks with these shapes, and the backup worker
// loads export on its own. The names are decided in the zod schemas; each entry here is `storedShapeOf` of the schema
// named beside it, which stored-json-shapes.test.ts checks entry by entry.

const oneOf = (values: readonly string[]): StoredJsonShape => ({ names: { oneOf: values } });
/** `sessionReferenceSchema`. */
const reference: StoredJsonShape = { names: { maxLength: 200 } };
/** `storedRecordIdSchema`. */
const recordId: StoredJsonShape = { names: { maxLength: 300 } };
const time: StoredJsonShape = { names: { format: "datetime" } };

/** `verificationSchema`. */
const VERIFICATION: StoredJsonShape = { props: { status: oneOf(VERIFICATION_STATUSES) } };
/** `storedReportBlocksSchema`. */
const REPORT_BLOCKS: StoredJsonShape = { item: { props: { sourceSessionIds: { item: reference } } } };
/** `reportPresentationStateSchema`. */
const REPORT_PRESENTATION: StoredJsonShape = {
  props: {
    pinned: { item: oneOf(REPORT_SECTION_KEYS) },
    hidden: { item: oneOf(REPORT_SECTION_KEYS) },
    overrides: { item: { props: { section: oneOf(REPORT_SECTION_KEYS) } } },
  },
};
/** `storedKnowledgePageSectionsSchema`. */
const KNOWLEDGE_PAGE_SECTIONS: StoredJsonShape = {
  item: {
    props: { heading: { names: { maxLength: 120 } }, sourceSessionIds: { item: reference }, sourcedThrough: time },
  },
};
const AGENT_REVIEW_PAGE_LIST: StoredJsonShape = {
  item: { props: { reasons: { item: oneOf(AGENT_REVIEW_PAGE_REASONS) } } },
};
/** `storedAgentReviewPagesSchema`: the list with its total, or alone. */
const AGENT_REVIEW_PAGES: StoredJsonShape = { props: { items: AGENT_REVIEW_PAGE_LIST }, ...AGENT_REVIEW_PAGE_LIST };
/** `storedAgentReviewResultsSchema`. */
const AGENT_REVIEW_RESULTS: StoredJsonShape = {
  item: {
    props: {
      itemKind: oneOf(AGENT_REVIEW_ITEM_KINDS),
      outcome: oneOf(AGENT_REVIEW_RESULT_OUTCOMES),
      knowledgeOutcome: oneOf(AGENT_REVIEW_KNOWLEDGE_OUTCOMES),
    },
  },
};
/** `storedKnowledgeReviewSchema`. */
const KNOWLEDGE_REVIEW: StoredJsonShape = {
  props: { reason: oneOf(["contradicted"]), sessionId: reference, at: time },
};
/** `storedKnowledgeSnapshotSchema`. */
const KNOWLEDGE_SNAPSHOT: StoredJsonShape = {
  props: {
    id: recordId,
    projectId: recordId,
    sessionId: reference,
    idempotencyKey: recordId,
    kind: oneOf(KNOWLEDGE_KINDS),
    status: oneOf(KNOWLEDGE_STATUSES),
    createdAt: time,
    updatedAt: time,
    lastConfirmedAt: time,
    lastConfirmedSessionId: reference,
    supersedesId: recordId,
    review: KNOWLEDGE_REVIEW,
    conventionConfirmedAt: time,
    conventionWithdrawal: {
      props: {
        at: time,
        by: oneOf(KNOWLEDGE_CONVENTION_ACTORS),
        reason: oneOf(KNOWLEDGE_CONVENTION_WITHDRAWAL_REASONS),
      },
    },
    writer: oneOf(KNOWLEDGE_CONVENTION_ACTORS),
    conventionPutBack: oneOf(KNOWLEDGE_CONVENTION_PUT_BACKS),
    keptSuccessorIds: { item: recordId },
  },
};
/** A changed-file entry without its path; without the names, a range in one entry could overwrite another's sources. */
const CHANGED_FILE_PROVENANCE: StoredJsonShape = {
  item: { props: { sources: { item: oneOf(CHANGED_FILE_SOURCES) } } },
};
/** Lists of text, or free-form details: no string in them is a name. */
const TEXT_ONLY = null;

/**
 * Every masked JSON column and its shape. Writing, export, both imports and `db:redact` all read a column's shape from
 * here, so a document masks the same way on every path.
 *
 * @internal test-only
 */
export const STORED_JSON_SHAPES: {
  readonly [T in ProjectDataTable]?: Readonly<Record<string, StoredJsonShape | null>>;
} = {
  sessions: { work_summary_json: TEXT_ONLY, verification_json: VERIFICATION },
  knowledge_pages: { sections_json: KNOWLEDGE_PAGE_SECTIONS },
  knowledge_page_versions: { sections_json: KNOWLEDGE_PAGE_SECTIONS },
  work_events: { details_json: TEXT_ONLY },
  session_verification_updates: { previous_json: VERIFICATION, resulting_json: VERIFICATION },
  session_work_summary_updates: {
    work_summary_json: TEXT_ONLY,
    previous_work_summary_json: TEXT_ONLY,
    resulting_work_summary_json: TEXT_ONLY,
  },
  knowledge: {
    tags_json: TEXT_ONLY,
    references_json: TEXT_ONLY,
    applies_to_json: TEXT_ONLY,
    review_json: KNOWLEDGE_REVIEW,
  },
  // `changed_fields_json` lists field names the service writes; no secret can sit beside them.
  knowledge_audit: { before_json: KNOWLEDGE_SNAPSHOT, after_json: KNOWLEDGE_SNAPSHOT, changed_fields_json: TEXT_ONLY },
  knowledge_candidates: { tags_json: TEXT_ONLY, references_json: TEXT_ONLY, applies_to_json: TEXT_ONLY },
  agent_review_requests: { completion_pages_json: AGENT_REVIEW_PAGES },
  agent_review_submissions: { results_json: AGENT_REVIEW_RESULTS },
  report_presentations: { state_json: REPORT_PRESENTATION },
  report_summaries: {
    themes_json: REPORT_BLOCKS,
    highlights_json: REPORT_BLOCKS,
    verification_json: REPORT_BLOCKS,
    comparison_json: REPORT_BLOCKS,
    risks_json: REPORT_BLOCKS,
    decisions_json: REPORT_BLOCKS,
    next_steps_json: REPORT_BLOCKS,
  },
};

/** A time as zod's `z.iso.datetime({ offset: true })` writes one, and only such characters. */
const ISO_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:?\d{2})$/;

function nameTest(rule: StoredNameRule): (value: string) => boolean {
  if ("oneOf" in rule) {
    const values = new Set(rule.oneOf);
    return (value) => values.has(value);
  }
  if ("format" in rule) return (value) => ISO_TIME.test(value);
  return (value) => {
    const trimmed = value.trim();
    return trimmed.length > 0 && trimmed.length <= rule.maxLength;
  };
}

const compiled = new WeakMap<StoredJsonShape, StoredShape>();
function compile(shape: StoredJsonShape): StoredShape {
  let result = compiled.get(shape);
  if (!result) {
    result = {
      ...(shape.props
        ? { props: new Map(Object.entries(shape.props).map(([key, child]) => [key, compile(child)])) }
        : {}),
      ...(shape.item ? { item: compile(shape.item) } : {}),
      // A name told by its length alone is free text; the other rules hold only a closed form.
      ...(shape.names ? { names: nameTest(shape.names), closed: !("maxLength" in shape.names) } : {}),
    };
    compiled.set(shape, result);
  }
  return result;
}

/** The shape masking reads for a stored JSON column; none for a column without names. Every masked JSON column is listed. */
export function storedShape(table: string, column: string): StoredShape | undefined {
  const shape = (STORED_JSON_SHAPES as Partial<Record<string, Readonly<Record<string, StoredJsonShape | null>>>>)[
    table
  ]?.[column];
  if (shape === undefined) throw new Error(`No stored shape is listed for ${table}.${column}.`);
  return shape ? compile(shape) : undefined;
}

/** The stored column of each report section. */
export const REPORT_BLOCK_COLUMNS: Readonly<Record<ReportSectionKey, string>> = {
  themes: "themes_json",
  highlights: "highlights_json",
  verification: "verification_json",
  comparison: "comparison_json",
  risks: "risks_json",
  decisions: "decisions_json",
  nextSteps: "next_steps_json",
};

/** The shape of each report section's stored column, by section, for masking a report's fields apart. */
export function reportBlockShapes(): Record<ReportSectionKey, StoredShape | undefined> {
  return Object.fromEntries(
    REPORT_SECTION_KEYS.map((key) => [key, storedShape("report_summaries", REPORT_BLOCK_COLUMNS[key])]),
  ) as Record<ReportSectionKey, StoredShape | undefined>;
}

function hasPath(entry: unknown): entry is { path: string } {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return false;
  return typeof (entry as { path?: unknown }).path === "string";
}

/**
 * A path links an entry to its changed file, so it is kept as written. Everything else is masked as one document,
 * because one secret can span several references. An unchanged document is returned as given.
 */
function maskProvenance<T>(value: T, mask: <V>(document: V, shape: StoredShape) => RedactedValue<V>): RedactedValue<T> {
  const shape = compile(CHANGED_FILE_PROVENANCE);
  if (!Array.isArray(value)) return mask(value, shape);
  const rest = value.map((entry: unknown) => {
    if (!hasPath(entry)) return entry;
    const { path: _path, ...others } = entry;
    return others;
  });
  const masked = mask(rest, shape);
  if (JSON.stringify(masked.value) === JSON.stringify(rest)) return { value, redactions: masked.redactions };
  const restored = value.map((entry: unknown, index) =>
    hasPath(entry) ? { path: entry.path, ...(masked.value[index] as object) } : masked.value[index],
  );
  return { value: restored as T, redactions: masked.redactions };
}

/** The provenance a caller sends: new text. */
export function redactChangedFilesProvenance<T>(value: T): RedactedValue<T> {
  return maskProvenance(value, redactValue);
}

/** Provenance put together from what is stored or already masked: content rules only. */
export function redactStoredChangedFilesProvenance<T>(value: T): RedactedValue<T> {
  return maskProvenance(value, redactStoredValue);
}

/** `sessions.changed_files_provenance_json` read back later; `blocks` as for `redactJsonText`. */
export function redactChangedFilesProvenanceJson(text: string, blocks: boolean | CopiedBlocks = false): RedactedText {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return redactStoredText(text, undefined, blocks);
  }
  // A repeated key hides text from the parsed value, so text that does not serialize back is masked as written.
  if (JSON.stringify(value) !== text) return redactJsonText(text, compile(CHANGED_FILE_PROVENANCE), blocks);
  const masked = maskProvenance(value, <V>(document: V, shape: StoredShape) => {
    const result = redactJsonText(JSON.stringify(document), shape, blocks);
    return { value: JSON.parse(result.value) as V, redactions: result.redactions };
  });
  return { value: masked.value === value ? text : JSON.stringify(masked.value), redactions: masked.redactions };
}

/** Masks a value about to be stored in `table.column` as one document, with that column's shape. */
export function redactStored<T>(table: ProjectDataTable, column: string, value: T): RedactedValue<T> {
  return redactValue(value, storedShape(table, column));
}

/** A copy of what is already stored, kept in `table.column`: tags in it are text, only the content rules read it. */
export function redactStoredCopy<T>(table: ProjectDataTable, column: string, value: T): RedactedValue<T> {
  return redactStoredValue(value, storedShape(table, column));
}
