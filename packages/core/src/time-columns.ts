import { readInstant } from "./instant.js";

/**
 * The stored times: every column that stores an instant of its own, which the product compares, orders or computes
 * with. Each holds NULL or a stored instant (`INSTANT_LAYOUT`, `readInstant`); a trigger generated from this list
 * refuses any other value, the upgrade (migration 57) rewrites other spellings of the same instant and stops on a text
 * that denotes none, and import refuses a file holding one. Each column is named once here, so the triggers, the
 * upgrade, the repair and the import check cover the same columns. A derived index's copy of a stored time is not
 * listed: it is named in `TIME_COLUMN_COPIES` with its source, and follows its source's text.
 *
 * `empty` names the meaning the empty text had in 1.7 where it had one:
 * - `"kept"`: the empty text is a stored value of the column, below every instant. Only a Knowledge page's coverage time
 *   (`''` is "every Session is new", what 1.7 and 1.8 write for a first save without a review token) and a page
 *   version's reading start (`''` is "read from the very first Session").
 * - `"absent"`: the empty text meant "no time", and is stored as NULL by the upgrade and by import.
 */
export interface TimeColumnEntry {
  readonly empty?: "kept" | "absent";
}

export const TIME_COLUMNS: Readonly<Record<string, Readonly<Record<string, TimeColumnEntry>>>> = {
  agent_read_audit: { created_at: {} },
  agent_review_request_items: { decided_at: {}, overturned_at: {} },
  agent_review_requests: { requested_at: {}, started_at: {}, completed_at: {} },
  agent_review_submissions: { created_at: {} },
  attention_preferences: { snoozed_until: {}, updated_at: {} },
  evidence: { captured_at: {}, voided_at: {}, state_changed_at: {} },
  knowledge: { created_at: {}, updated_at: {}, last_confirmed_at: {}, convention_confirmed_at: { empty: "absent" } },
  knowledge_audit: { occurred_at: {} },
  knowledge_candidate_requests: { requested_at: {}, started_at: {}, completed_at: {} },
  knowledge_candidates: { created_at: {}, decided_at: {} },
  knowledge_feedback: { occurred_at: {}, reversed_at: {} },
  knowledge_page_deletion_audit: { deleted_at: {} },
  knowledge_page_update_requests: { requested_at: {} },
  knowledge_page_versions: { created_at: {}, read_from_completed_at: { empty: "kept" } },
  knowledge_pages: {
    sourced_through: {},
    created_at: {},
    updated_at: {},
    covered_through_completed_at: { empty: "kept" },
  },
  metadata_backfill_requests: { requested_at: {}, started_at: {}, completed_at: {} },
  outstanding_cleanup_proposal_evidence: { session_updated_at: {}, session_completed_at: {} },
  outstanding_cleanup_proposals: { created_at: {}, decided_at: {} },
  outstanding_cleanup_request_items: { item_updated_at: {}, source_updated_at: {}, source_completed_at: {} },
  outstanding_cleanup_requests: { requested_at: {}, completed_at: {} },
  outstanding_cleanup_submissions: { created_at: {} },
  outstanding_item_events: { created_at: {} },
  outstanding_items: { created_at: {}, updated_at: {}, retired_at: {} },
  project_data_import_audits: { imported_at: {} },
  project_deletion_audit: { deleted_at: {} },
  project_location_audit: { changed_at: {} },
  projects: { created_at: {}, updated_at: {}, last_ingested_at: {} },
  raw_snapshots: { captured_at: {} },
  report_presentations: { created_at: {} },
  report_summaries: { created_at: {} },
  report_synthesis_requests: { requested_at: {}, started_at: {}, completed_at: {} },
  session_decisions: { reviewed_at: {}, retired_at: {} },
  session_deletion_audit: { deleted_at: {} },
  session_diagrams: { created_at: {}, voided_at: {}, state_changed_at: {} },
  session_links: { created_at: {}, removed_at: {}, changed_at: {} },
  session_summary_updates: { created_at: {} },
  session_verification_updates: { created_at: {} },
  session_work_summary_updates: { created_at: {} },
  sessions: {
    completed_at: {},
    created_at: {},
    voided_at: {},
    started_at: {},
    updated_at: {},
    content_updated_at: {},
  },
  void_audit: { occurred_at: {} },
  work_events: { occurred_at: {} },
};

/**
 * Columns whose name reads like a time and that are neither stored times nor copies of one, each with its reason: not
 * an instant, or a file-level contract. A test keeps every such column of the schema in exactly one of the three lists
 * (`TIME_COLUMNS`, `TIME_COLUMN_COPIES`, this one).
 */
export const NOT_TIME_COLUMNS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  schema_migrations: {
    applied_at: "file-level contract: read by builds that hold no migrated store, and its shape never changes",
  },
  database_maintenance_runs: {
    started_at: "file-level contract: read by builds that hold no migrated store (1.7.9's inspection)",
    completed_at: "file-level contract: read by builds that hold no migrated store (1.7.9's inspection)",
  },
  report_synthesis_requests: {
    range_from: "a calendar date (YYYY-MM-DD) of the report's zone, not an instant",
    range_to: "a calendar date (YYYY-MM-DD) of the report's zone, not an instant",
    time_zone: "an IANA zone name",
  },
  report_summaries: {
    range_from: "a calendar date (YYYY-MM-DD) of the report's zone, not an instant",
    range_to: "a calendar date (YYYY-MM-DD) of the report's zone, not an instant",
  },
  report_summary_replacements: {
    range_from: "a calendar date (YYYY-MM-DD) of the report's zone, not an instant",
    range_to: "a calendar date (YYYY-MM-DD) of the report's zone, not an instant",
  },
  session_paths: {
    completed_at: "derived: milliseconds of sessions.completed_at, written by the path projection",
  },
  open_sessions: {
    completed_at: "derived: the text of sessions.completed_at, written by the triggers that keep the table",
  },
  path_stats: {
    last_changed_at: "derived: the newest session_paths.completed_at of a path, in milliseconds",
  },
  knowledge_waiting: {
    baseline_at: "derived: milliseconds of the later of created_at and the last confirmation, by the path projection",
    doubted_at: "derived: milliseconds of the oldest contradiction not settled, written by the path projection",
    latest_at: "derived: session_paths.completed_at of the newest change of what the Knowledge covers",
    previous_at: "derived: the same without the Session of latest_at",
  },
  knowledge_page_state: {
    requested_at:
      "derived: milliseconds of the page's newest pending update request, written by the page state projection",
    saved_at:
      "derived: milliseconds of created_at of the page's current version or of the page, written by the page state projection",
  },
};

/**
 * A derived index's copy of a stored time: the indexer writes `table.column` from `source.column` of the row whose
 * `source.key` equals the copy's `key` (and, where the index holds several kinds of document, whose `docType` column
 * names this source). The copy is right when it equals its source's text, so it is not a stored time of its own: no
 * preflight, trigger or canonicalizer reads it. This is the one declaration of which copy follows which source. The
 * upgrade's copy step (`storedTimeCopyTriggers`), the "copy differs from its source" check, the tests and the bench are
 * generated from it, and a test holds the indexer (`SearchRepository`) to it.
 */
export interface TimeColumnCopy {
  readonly table: string;
  readonly column: string;
  readonly key: string;
  readonly docType?: { readonly column: string; readonly value: string };
  readonly source: { readonly table: string; readonly column: string; readonly key: string };
}

const SESSION_TIME = { table: "sessions", column: "completed_at", key: "id" } as const;
const KNOWLEDGE_TIME = { table: "knowledge", column: "updated_at", key: "id" } as const;

export const TIME_COLUMN_COPIES: readonly TimeColumnCopy[] = [
  {
    table: "search_documents",
    column: "doc_date",
    key: "doc_id",
    docType: { column: "doc_type", value: "session" },
    source: SESSION_TIME,
  },
  {
    table: "search_documents",
    column: "doc_date",
    key: "doc_id",
    docType: { column: "doc_type", value: "knowledge" },
    source: KNOWLEDGE_TIME,
  },
];

/**
 * Rows of a stored-time table the search indexer joins into one Session document in the order of that time, ties by
 * rowid: the work events (one `event` block) and the raw snapshots (the `raw` blocks' order). Respelling such a time can
 * change that order (`…10:00:00Z` sorts after `…10:00:00.500Z` as text), and with it the document a rebuild writes, so
 * the upgrade marks exactly the Sessions whose order changes. The indexer's reads are generated from this list too.
 */
export interface TimeOrderedIndexSource {
  readonly table: string;
  readonly column: string;
  readonly sessionKey: string;
}

export const TIME_ORDERED_INDEX_SOURCES: readonly TimeOrderedIndexSource[] = [
  { table: "work_events", column: "occurred_at", sessionKey: "session_id" },
  { table: "raw_snapshots", column: "captured_at", sessionKey: "session_id" },
];

/**
 * Stored times of columns that are gone: an older database still has them until its upgrade removes them, and an older
 * file still carries them, so both are read by the same rule as the listed ones.
 */
export const RETIRED_TIME_COLUMNS: typeof TIME_COLUMNS = { knowledge_pages: { update_requested_at: {} } };

/** One listed column, by table and name, with its entry. */
export interface TimeColumn extends TimeColumnEntry {
  readonly table: string;
  readonly column: string;
}

const columnList = (listed: typeof TIME_COLUMNS): readonly TimeColumn[] =>
  Object.entries(listed).flatMap(([table, columns]) =>
    Object.entries(columns).map(([column, entry]) => ({ table, column, ...entry })),
  );

export const TIME_COLUMN_LIST: readonly TimeColumn[] = columnList(TIME_COLUMNS);
export const RETIRED_TIME_COLUMN_LIST: readonly TimeColumn[] = columnList(RETIRED_TIME_COLUMNS);

/**
 * A stored time inside a JSON column: the column holds an array, and each object element may carry `key`, which is
 * JSON null or a stored instant (no empty text). The product compares it as text with listed columns, so it follows
 * the same rule; findings and readings name it as the column `<column>[].<key>`.
 */
export interface TimeJsonField {
  readonly table: string;
  readonly column: string;
  readonly key: string;
}

/** A Knowledge page section's baseline: the save time its sources were checked against (`sourced_through`'s copy). */
export const TIME_JSON_FIELDS: readonly TimeJsonField[] = [
  { table: "knowledge_pages", column: "sections_json", key: "sourcedThrough" },
];

/** What `readStoredTime` answers. */
export type StoredTimeReading =
  | { kind: "stored"; value: string | null }
  | { kind: "outside"; side: "before" | "after"; exact: string }
  | { kind: "unreadable" };

/**
 * What a value of a listed column is stored as: its stored instant, NULL or the kept empty text by the column's entry,
 * or nothing (`outside`, `unreadable`). `readings` are the owner's answers for texts that denote no stored instant,
 * keyed on the text alone, so every column holding one text gets one value. A function of the value and its column
 * only: applying it twice gives what applying it once gave.
 */
export function readStoredTime(
  entry: TimeColumnEntry,
  value: unknown,
  readings?: ReadonlyMap<string, string>,
): StoredTimeReading {
  if (value === null || value === undefined) return { kind: "stored", value: null };
  if (typeof value !== "string") return { kind: "unreadable" };
  if (value === "" && entry.empty === "kept") return { kind: "stored", value: "" };
  if (value === "" && entry.empty === "absent") return { kind: "stored", value: null };
  const reading = readings?.get(value);
  if (reading !== undefined) return { kind: "stored", value: reading };
  const read = readInstant(value);
  return read.kind === "instant" ? { kind: "stored", value: read.value } : read;
}

/** One distinct value of one listed column that cannot be stored, with how many rows hold it. */
export interface StoredTimeFinding {
  /** `outside`: a valid instant an earlier version accepted, outside UTC years 0000–9999. `unreadable`: not a time. */
  kind: "outside" | "unreadable";
  side?: "before" | "after";
  /** For `outside`: the instant the text denotes, exactly. */
  exact?: string;
  table: string;
  column: string;
  /** The value as stored: a text, the byte length of a BLOB, or a number. */
  value: string | { blobBytes: number } | number;
  count: number;
}

function findingValue(value: unknown): StoredTimeFinding["value"] {
  if (typeof value === "string" || typeof value === "number") return value;
  if (typeof value === "bigint") return Number(value);
  if (value instanceof Uint8Array) return { blobBytes: value.byteLength };
  return String(value);
}

/** The finding for `count` rows of `entry` holding `value`, or undefined when the value can be stored. */
export function storedTimeFinding(
  entry: TimeColumn,
  value: unknown,
  count: number,
  readings?: ReadonlyMap<string, string>,
): StoredTimeFinding | undefined {
  const read = readStoredTime(entry, value, readings);
  if (read.kind === "stored") return undefined;
  return {
    kind: read.kind,
    ...(read.kind === "outside" ? { side: read.side, exact: read.exact } : {}),
    table: entry.table,
    column: entry.column,
    value: findingValue(value),
    count,
  };
}

/**
 * The line of a group of findings of one column: class, column, value, count, `others` (words that say the line stands
 * for more values, as the import's summary does), meaning.
 */
export function storedTimeGroupLine(finding: StoredTimeFinding, others: string): string {
  const shown =
    typeof finding.value === "string"
      ? JSON.stringify(finding.value)
      : typeof finding.value === "number"
        ? `the number ${finding.value}`
        : `a BLOB of ${finding.value.blobBytes} bytes (no reading can name it; only an edit of the database removes it)`;
  const meaning =
    finding.kind === "outside"
      ? `outside:${finding.side}, reads as ${finding.exact}: a valid time an earlier version accepted; 1.8 stores UTC years 0000–9999`
      : "unreadable: not a time";
  return `  ${finding.table}.${finding.column} ${shown} ×${finding.count}${others} — ${meaning}`;
}

/** The finding's line, the same in the upgrade, the repair listing and import: class, column, value, count, meaning. */
export function storedTimeFindingLine(finding: StoredTimeFinding): string {
  return storedTimeGroupLine(finding, "");
}

/** The column name a JSON field's findings and readings use. */
export function timeJsonFieldColumn(field: TimeJsonField): TimeColumn {
  return { table: field.table, column: `${field.column}[].${field.key}` };
}

/** What `readStoredJsonTimes` answers: the text to store, how many values it respelled, and the values it cannot store. */
export interface StoredJsonTimes {
  value: string;
  rewritten: number;
  refused: unknown[];
}

/**
 * The JSON text with each element's `field.key` read as a stored time (`readStoredTime`, with the same readings), a
 * function of the text alone. The text is returned unchanged when no value changes, and when it is not a JSON array
 * (its own check refuses that).
 */
export function readStoredJsonTimes(
  field: TimeJsonField,
  text: string,
  readings?: ReadonlyMap<string, string>,
): StoredJsonTimes {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { value: text, rewritten: 0, refused: [] };
  }
  if (!Array.isArray(parsed)) return { value: text, rewritten: 0, refused: [] };
  let rewritten = 0;
  const refused: unknown[] = [];
  for (const element of parsed as unknown[]) {
    if (typeof element !== "object" || element === null || Array.isArray(element) || !Object.hasOwn(element, field.key))
      continue;
    const record = element as Record<string, unknown>;
    const read = readStoredTime({}, record[field.key], readings);
    if (read.kind !== "stored") refused.push(record[field.key]);
    else if (read.value !== record[field.key]) {
      record[field.key] = read.value;
      rewritten += 1;
    }
  }
  return { value: rewritten > 0 ? JSON.stringify(parsed) : text, rewritten, refused };
}

/** Findings of many rows, one per (column, value), in the order first met. */
export class StoredTimeFindings {
  private readonly byKey = new Map<string, StoredTimeFinding>();

  public add(entry: TimeColumn, value: unknown, readings?: ReadonlyMap<string, string>): boolean {
    // Every time value of a file or table comes through here: only a refused one needs a key.
    const finding = storedTimeFinding(entry, value, 1, readings);
    if (!finding) return false;
    const key = JSON.stringify([
      entry.table,
      entry.column,
      typeof value,
      value instanceof Uint8Array ? value.byteLength : value,
    ]);
    const known = this.byKey.get(key);
    if (known) known.count += 1;
    else this.byKey.set(key, finding);
    return true;
  }

  public get list(): StoredTimeFinding[] {
    return [...this.byKey.values()];
  }
}
