import type { ProjectDataRow, ProjectDataTable, ProjectDataValue } from "@work-intelligence/core";

/** Tables not listed are append-only history: a differing copy with the same ID stays a conflict. */
export const VERSION_TIME_FIELDS: Partial<Record<ProjectDataTable, readonly string[]>> = {
  // completed_at is when the work finished, which a correction may move back: not a version.
  // updated_at also moves for a link, evidence or a report, which travel as rows of their own: not a version either.
  sessions: ["created_at", "content_updated_at", "voided_at"],
  evidence: ["captured_at", "voided_at", "state_changed_at"],
  knowledge: ["created_at", "updated_at", "last_confirmed_at"],
  session_decisions: ["reviewed_at"],
  knowledge_pages: ["created_at", "updated_at"],
  session_diagrams: ["created_at", "voided_at", "state_changed_at"],
  knowledge_candidate_requests: ["requested_at", "started_at", "completed_at"],
  knowledge_candidates: ["created_at", "decided_at"],
  report_synthesis_requests: ["requested_at", "started_at", "completed_at"],
  report_summaries: ["created_at"],
  attention_preferences: ["updated_at"],
  metadata_backfill_requests: ["requested_at", "started_at", "completed_at"],
  outstanding_items: ["created_at", "updated_at"],
  outstanding_cleanup_requests: ["requested_at", "completed_at"],
  outstanding_cleanup_proposals: ["created_at", "decided_at"],
  agent_review_requests: ["requested_at", "started_at", "completed_at"],
  agent_review_request_items: ["decided_at", "overturned_at"],
  // A link or unlink sets changed_at; a row never changed since it was created is as old as created_at.
  session_links: ["created_at", "changed_at"],
};

/** The column that says it when a version time is NULL: a Session's content time is stored from its first own write on. */
const VERSION_TIME_FALLBACK: Readonly<Record<string, string>> = { content_updated_at: "updated_at" };

/**
 * Exported Session columns that are no content: the count each side derives, and `updated_at`, which also moves for a
 * link, evidence or a report written beside the Session (rows of their own). An import never compares them.
 */
export const SESSION_UNCOMPARED_COLUMNS = ["redaction_count", "updated_at"] as const;

/** Every column a version is read from: what a caller of `versionRank` must select. */
export function versionColumns(table: ProjectDataTable): string[] {
  return (VERSION_TIME_FIELDS[table] ?? []).flatMap((field) => [field, VERSION_TIME_FALLBACK[field] ?? []].flat());
}

/** One version time of a row, as every reader of a version takes it. */
export function versionTimeValue(row: ProjectDataRow, field: string): ProjectDataValue {
  return row[field] ?? row[VERSION_TIME_FALLBACK[field] ?? field] ?? null;
}

export function versionRank(table: ProjectDataTable, row: ProjectDataRow): number | undefined {
  if (table === "outstanding_cleanup_request_items") {
    return typeof row.examined_submission_id === "string" ? 1 : 0;
  }
  const fields = VERSION_TIME_FIELDS[table];
  if (!fields) {
    return undefined;
  }
  let latest = Number.NEGATIVE_INFINITY;
  for (const field of fields) {
    const value = versionTimeValue(row, field);
    if (typeof value !== "string") {
      continue;
    }
    const time = Date.parse(value);
    if (Number.isFinite(time) && time > latest) {
      latest = time;
    }
  }
  // A mutable row with none of its time columns set has never changed: any dated copy is newer.
  return latest;
}

/**
 * `rank(row) + 1 ms`: the time of a write no person or Agent asked for. It is a function of the row, so the write gives
 * the same row on every machine and stays below any later edit of the text it was made on.
 */
export function rankSuccessor(table: ProjectDataTable, row: ProjectDataRow): string {
  return new Date(versionRank(table, row)! + 1).toISOString();
}

/** `rank(row)` as SQL, read from the row as it was; '' when none of its time columns is set. */
export function rankSql(table: ProjectDataTable): string {
  const fields = VERSION_TIME_FIELDS[table];
  if (!fields) throw new Error(`${table} has no version time columns.`);
  const columns = fields.map((field) => {
    const fallback = VERSION_TIME_FALLBACK[field];
    return `COALESCE(${field}, ${fallback ? `${fallback}, ` : ""}'')`;
  });
  // A one-argument MAX is the aggregate function.
  return columns.length > 1 ? `MAX(${columns.join(", ")})` : columns[0]!;
}

/**
 * The value `max(now, rank(row) + 1 ms)` as SQL for a `SET` of an `UPDATE <table>`: it reads the row as it was, so a
 * write that changes portable columns ranks above the row it replaced, in the same statement, O(1) per row. `now` is
 * the placeholder of the current time. A rank at the last representable millisecond fails the write
 * (`abs` of the minimum integer overflows) instead of storing NULL or an unreadable time.
 */
export function advancedAtSql(table: ProjectDataTable, now = "?1"): string {
  const rank = rankSql(table);
  return `(SELECT CASE WHEN ${now} > r THEN ${now} ELSE COALESCE(strftime('%Y-%m-%dT%H:%M:%fZ', r, '+0.001 seconds'), abs(-9223372036854775808)) END FROM (SELECT ${rank} AS r))`;
}

/**
 * A content time at the last instant that can be written has no successor (only a file can bring one), so the edit is
 * refused and nothing is written.
 */
export class SessionContentTimeError extends Error {
  public readonly code = "conflict";

  public constructor() {
    super("這筆工作紀錄的內容時間已經是可記錄的最後一刻（來自匯入的檔案），無法再修改；沒有保存任何內容。");
    this.name = "SessionContentTimeError";
  }
}

/** Runs a statement that uses `advancedAtSql` on `sessions`, naming the one failure it has of its own. */
export function writeContentTime<T>(write: () => T): T {
  try {
    return write();
  } catch (error) {
    if (error instanceof Error && error.message === "integer overflow") throw new SessionContentTimeError();
    throw error;
  }
}
