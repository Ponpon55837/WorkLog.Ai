/**
 * The waiting list as one ordered stream per kind and reason (#659):
 *
 *   A = { i | its source holds, its project is tracked }
 *   key(i) = (priority of the reason, time desc, kind, walk_seq desc, position of a decision in its Session)
 *
 * A reason has one priority, so streams of two priorities never interleave. Inside a stream the projects are merged by
 * the queue of a recursive CTE (a priority queue: `ORDER BY` of its recursive part): one index seek per row listed and
 * one per project, whatever the number of rows stored.
 */
import { ATTENTION_KINDS, type AttentionKind, type AttentionReason } from "@work-intelligence/core";
import { byRowid, throughIndex, type KeyedTable, type NamedReadIndex } from "./database-schema.js";
import { MISSING_DETAILS_SQL, OPEN_DECISION_SQL } from "./query/attention-index-sql.js";
import { answeredReportRequestSql } from "./report-versions.js";
import { byIdList, TRACKED_PROJECT_IDS_SQL, TRACKED_PROJECT_SQL } from "./query/single-candidate.js";
import { CELLS } from "./stored-cells.js";
import { storedEntriesSql } from "./stored-cell-sql.js";

/** [priority, time, kind, walk_seq, position] */
export type WalkKey = readonly [priority: number, at: string, kind: number, seq: number, position: number];

/** One reminder, before what it shows is read. */
export interface AttentionRow {
  readonly key: WalkKey;
  readonly kind: AttentionKind;
  readonly reason: AttentionReason;
  readonly sourceId: string;
  readonly projectId: string | null;
  /** Of a decision, the Session it was made in. */
  readonly sessionId?: string;
}

/** How a table names the project of a row. */
interface ProjectKey {
  /** Of the row, and the first of `index`. */
  column: string;
  /** Every tracked project (alias `p`) by that name. */
  tracked: string;
  /** The id of the project so named, of the SQL expression that names it. */
  id: (name: string) => string;
}

/** Rows of one table in the order (time desc, walk_seq desc) of an index that starts with the project. */
export interface OrderedRows {
  table: KeyedTable;
  project: ProjectKey;
  index: NamedReadIndex;
  at: string;
  /** How `at` is stored: a canonical instant, or milliseconds. */
  clock: "text" | "ms";
  /** The index range of a project's rows; `row` is an alias and its dot. */
  where: (row: string) => string;
  /** Rows that belong to no project are read too. */
  unscoped?: true;
  /** From the row `t` to the rows listed. */
  join?: string;
  /** Of the rows `join` finds for one `t`, the first in the order of the list. */
  first?: string;
  /** What no index holds. */
  holds?: string;
  source: string;
  session?: string;
  position?: string;
}

/** `heads`: a project's newest row stands for the project. */
export interface AttentionStream extends OrderedRows {
  kind: AttentionKind;
  reason: AttentionReason;
  priority: number;
  shape: "queue" | "heads";
  /** `FROM` a bound list of source ids, for the rows of those alone. */
  byId: string;
}

export type StreamRow = {
  at: string | number;
  seq: number;
  source_id: string;
  project_id: string | null;
  session_id: string | null;
  position: number;
};

const BY_ID: ProjectKey = { column: "project_id", tracked: TRACKED_PROJECT_IDS_SQL, id: (name) => name };
const BY_NUMBER: ProjectKey = {
  column: "project",
  tracked: `SELECT p.walk_seq FROM ${throughIndex("idx_projects_status_id", "p")} WHERE p.status = 'tracked'`,
  id: (name) => `(SELECT row_project.id FROM ${throughIndex("ux_projects_walk_seq", "row_project")}
    WHERE row_project.walk_seq = ${name})`,
};

const MAX = Number.MAX_SAFE_INTEGER;
/** After every canonical instant. */
const LAST_TEXT = "~";

function requestStream(
  kind: "synthesis" | "backfill",
  reason: "failed" | "pending" | "processing",
  priority: number,
): AttentionStream {
  const synthesis = kind === "synthesis";
  const table = synthesis ? "report_synthesis_requests" : "metadata_backfill_requests";
  // A report request is shown unless a later one answers it; a backfill request unless it is not the latest of its scope.
  const answered = synthesis
    ? answeredReportRequestSql("t")
    : `EXISTS (SELECT 1 FROM ${throughIndex("idx_metadata_backfill_requests_scope", "b")}
        WHERE b.project_id IS t.project_id AND b.status IN ('pending', 'processing', 'completed', 'failed', 'cancelled')
          AND b.scope_type = t.scope_type AND b.requested_at >= t.requested_at
          AND (b.requested_at > t.requested_at OR b.id > t.id))`;
  return {
    kind,
    reason,
    priority,
    shape: "queue",
    table,
    project: BY_ID,
    index: synthesis ? "idx_report_synthesis_requests_list" : "idx_metadata_backfill_requests_scope",
    at: "requested_at",
    clock: "text",
    where: (row) => `${row}status = '${reason}'`,
    unscoped: true,
    holds: `NOT ${answered}
      AND NOT EXISTS (SELECT 1 FROM json_each(${storedEntriesSql("t.source_session_ids_json", CELLS[table].source_session_ids_json)}) j
        WHERE (SELECT s.voided_at IS NULL AND ${TRACKED_PROJECT_SQL("s")}
            AND (t.project_id IS NULL OR s.project_id = t.project_id)
          FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = j.value) IS NOT 1)`,
    source: "t.id",
    byId: `${byIdList(synthesis ? "sqlite_autoindex_report_synthesis_requests_1" : "sqlite_autoindex_metadata_backfill_requests_1", "t")}
      ON t.id = ids.value`,
  };
}

const knowledgeStream = (reason: "review" | "stale", stored: number, priority: number): AttentionStream => ({
  kind: "knowledge",
  reason,
  priority,
  shape: "queue",
  table: "knowledge_waiting",
  project: BY_NUMBER,
  index: "idx_knowledge_waiting_reason",
  at: "at",
  clock: "ms",
  where: (row) => `${row}reason = ${stored}`,
  source: "t.knowledge_id",
  byId: `${byIdList("sqlite_autoindex_knowledge_waiting_1", "t")} ON t.knowledge_id = ids.value`,
});

/** `priority` is the reason as the page state stores it, which is the order the pages are asked for in. */
const pageStream = (reason: "requested" | "review" | "new_data", priority: 0 | 3 | 4): AttentionStream => ({
  kind: "knowledge_page",
  reason,
  priority,
  shape: "queue",
  table: "knowledge_page_state",
  project: BY_NUMBER,
  index: "idx_knowledge_page_state_project_waiting",
  at: "at",
  clock: "ms",
  where: (row) => `${row}reason = ${priority}`,
  source: "t.page_id",
  byId: `${byIdList("sqlite_autoindex_knowledge_page_state_1", "t")} ON t.page_id = ids.value`,
});

/** One reminder per project, at the place of its newest Session with an unfinished item or a missing detail. */
function headStream(kind: "outstanding" | "metadata", priority: number): AttentionStream {
  const table = kind === "outstanding" ? "open_sessions" : "sessions";
  const rows = {
    table,
    project: BY_ID,
    index: kind === "outstanding" ? "idx_open_sessions_order" : "idx_sessions_missing_details",
    at: "completed_at",
    clock: "text",
    where: kind === "outstanding" ? (row: string) => `${row}kind = 'outstanding'` : MISSING_DETAILS_SQL,
    source: "t.project_id",
  } as const satisfies OrderedRows;
  return {
    ...rows,
    kind,
    reason: kind === "outstanding" ? "open" : "missing",
    priority,
    shape: "heads",
    byId: `json_each(?) ids CROSS JOIN ${byRowid(table, "t")} ON t.rowid = ${newestSql(rows, "ids.value")}`,
  };
}

/** The key of the first row of a project, or of the first after a place in it. */
function newestSql(
  { project: by, index, at, where, unscoped }: Omit<OrderedRows, "table">,
  project: string,
  after = "",
) {
  return `(SELECT n.rowid FROM ${throughIndex(index, "n")}
      WHERE n.${by.column} ${unscoped ? "IS" : "="} ${project} AND ${where("n.")} ${after}
      ORDER BY n.${at} DESC, n.walk_seq DESC LIMIT 1)`;
}

export const ATTENTION_STREAMS: readonly AttentionStream[] = [
  requestStream("synthesis", "failed", 0),
  requestStream("backfill", "failed", 0),
  knowledgeStream("review", 1, 0),
  pageStream("requested", 0),
  requestStream("synthesis", "pending", 1),
  requestStream("backfill", "pending", 1),
  {
    kind: "decision",
    reason: "pending",
    priority: 1,
    shape: "queue",
    table: "open_sessions",
    project: BY_ID,
    index: "idx_open_sessions_order",
    at: "completed_at",
    clock: "text",
    where: (row) => `${row}kind = 'decision'`,
    join: `CROSS JOIN ${throughIndex("idx_session_decisions_open", "d")}
      ON d.session_id = t.session_id AND ${OPEN_DECISION_SQL("d.")}`,
    first: `d.position = (SELECT f.position FROM ${throughIndex("idx_session_decisions_open", "f")}
      WHERE f.session_id = t.session_id AND ${OPEN_DECISION_SQL("f.")} ORDER BY f.position LIMIT 1)`,
    source: "d.id",
    session: "t.session_id",
    position: "d.position",
    byId: `${byIdList("sqlite_autoindex_session_decisions_1", "d")} ON d.id = ids.value AND ${OPEN_DECISION_SQL("d.")}
      CROSS JOIN ${throughIndex("sqlite_autoindex_open_sessions_1", "t")} ON t.session_id = d.session_id`,
  },
  knowledgeStream("stale", 2, 2),
  pageStream("review", 3),
  pageStream("new_data", 4),
  headStream("metadata", 4),
  headStream("outstanding", 5),
  requestStream("synthesis", "processing", 6),
  requestStream("backfill", "processing", 6),
];

/** What a person put away, the newest choice first. */
export const PUT_AWAY_ROWS: OrderedRows = {
  table: "attention_preferences",
  project: BY_ID,
  index: "idx_attention_preferences_put_away",
  at: "updated_at",
  clock: "text",
  where: (row) => `${row}state <> 'visible'`,
  source: "t.source_id",
};

const partitionsSql = ({ project, unscoped }: OrderedRows, given: boolean) =>
  given ? `${project.tracked} AND p.id = ?3` : `${project.tracked}${unscoped ? " UNION ALL SELECT NULL" : ""}`;

const columnsOf = ({ project, source, session, position }: OrderedRows) =>
  `${source} AS source_id, ${project.id(`t.${project.column}`)} AS project_id, ${session ?? "NULL"} AS session_id, ${position ?? "0"} AS position`;

const conditions = (parts: readonly (string | undefined)[]) => {
  const held = parts.filter((part) => part !== undefined);
  return held.length > 0 ? `WHERE ${held.join(" AND ")}` : "";
};

/**
 * The rows after a place, in order. Bound: the time and walk_seq of the place, then with `given` a project's id, in ?1 to
 * ?3. `columns` of `t` are selected besides.
 */
export function orderedRowsSql(rows: OrderedRows, given: boolean, columns = ""): string {
  const { table, at, join = "" } = rows;
  // `+` takes the affinity of the queue's columns away: with it SQLite seeks on the time alone and passes over every
  // row of that instant again at each step.
  const after = (time: string, seq: string) => `AND (n.${at}, n.walk_seq) < (+${time}, +${seq})`;
  return `WITH RECURSIVE parts(p) AS MATERIALIZED (${partitionsSql(rows, given)}),
    queue(p, at, seq, id) AS (
      SELECT parts.p, t.${at}, t.walk_seq, t.rowid
        FROM parts CROSS JOIN ${byRowid(table, "t")} ON t.rowid = ${newestSql(rows, "parts.p", after("?1", "?2"))}
      UNION ALL
      SELECT queue.p, t.${at}, t.walk_seq, t.rowid
        FROM queue CROSS JOIN ${byRowid(table, "t")} ON t.rowid = ${newestSql(rows, "queue.p", after("queue.at", "queue.seq"))}
      ORDER BY 2 DESC, 3 DESC)
    SELECT queue.at, queue.seq, ${columnsOf(rows)}${columns}
    FROM queue CROSS JOIN ${byRowid(table, "t")} ON t.rowid = queue.id ${join} ${conditions([rows.holds])}`;
}

/** As `orderedRowsSql`, of the first row of each project. Every one is read and sorted. */
export function headsSql(rows: OrderedRows, given: boolean): string {
  const { table, at, join = "" } = rows;
  return `WITH parts(p) AS MATERIALIZED (${partitionsSql(rows, given)})
    SELECT t.${at} AS at, t.walk_seq AS seq, ${columnsOf(rows)}
    FROM parts CROSS JOIN ${byRowid(table, "t")} ON t.rowid = ${newestSql(rows, "parts.p")} ${join}
    ${conditions([`(t.${at}, t.walk_seq) < (?1, ?2)`, rows.first])} ORDER BY 1 DESC, 2 DESC`;
}

export function streamSql(stream: AttentionStream, given: boolean): string {
  return stream.shape === "heads" ? headsSql(stream, given) : orderedRowsSql(stream, given);
}

/** The rows of a bound list of source ids. */
export function streamByIdSql(stream: AttentionStream): string {
  const { column, tracked } = stream.project;
  const listed = `+t.${column} IN (${tracked})`;
  const project = stream.unscoped ? `(t.${column} IS NULL OR ${listed})` : listed;
  return `SELECT t.${stream.at} AS at, t.walk_seq AS seq, ${columnsOf(stream)}
    FROM ${stream.byId} ${conditions([stream.where("t."), project, stream.holds])}`;
}

/**
 * How many rows a stream has of each project: its index range, and the seek of each row that `join` or `holds` needs. A
 * count per project of `parts`, where `GROUP BY` would sort every row counted.
 */
export function streamCountsSql(stream: AttentionStream, given: boolean): string {
  const { project, index, unscoped, where, join = "", holds, shape } = stream;
  const count =
    shape === "heads"
      ? `${newestSql(stream, "parts.p")} IS NOT NULL`
      : `(SELECT COUNT(*) FROM ${throughIndex(index, "t")} ${join}
          ${conditions([`t.${project.column} ${unscoped ? "IS" : "="} parts.p`, where("t."), holds])})`;
  return `WITH parts(p) AS MATERIALIZED (${partitionsSql(stream, given).replace("?3", "?1")})
    SELECT ${project.id("parts.p")} AS project_id, ${count} AS count FROM parts`;
}

export const kindRank = (kind: AttentionKind) => ATTENTION_KINDS.indexOf(kind);

/** Negative when `a` comes first. */
export function compareWalkKeys(a: readonly (string | number)[], b: readonly (string | number)[]): number {
  const directions = [1, -1, 1, -1, 1];
  for (const [index, direction] of directions.entries())
    if (a[index] !== b[index]) return a[index]! < b[index]! ? -direction : direction;
  return 0;
}

/** The place before the first row of `rows`. */
export function startOf({ clock }: OrderedRows): [string | number, number] {
  return [clock === "ms" ? MAX : LAST_TEXT, MAX];
}

/**
 * Where a stream goes on after `key`, on its own (time, walk_seq). A Session cut between two of its decisions is read
 * again; the reader passes over those at or before the key.
 */
export function placeAfter(stream: AttentionStream, key: WalkKey | undefined): [string | number, number] {
  if (!key || stream.priority !== key[0]) return startOf(stream);
  const [, at, kind, seq] = key;
  const time = stream.clock === "ms" ? Date.parse(at) : at;
  const rank = kindRank(stream.kind);
  if (rank < kind) return [time, -1];
  if (rank > kind) return [time, MAX];
  return [time, stream.position ? seq + 1 : seq];
}

export function toAttentionRow(stream: AttentionStream, row: StreamRow): AttentionRow {
  const at = typeof row.at === "number" ? new Date(row.at).toISOString() : row.at;
  return {
    key: [stream.priority, at, kindRank(stream.kind), row.seq, row.position],
    kind: stream.kind,
    reason: stream.reason,
    sourceId: row.source_id,
    projectId: row.project_id,
    ...(row.session_id === null ? {} : { sessionId: row.session_id }),
  };
}
