/**
 * The versions of a report and which of them are current. A report synthesis request fixes a group: its project, period,
 * dates and the key of the calendar its days were computed in. Every summary published for a request of the group is a
 * version of it. A publish records, for each version it saw as unreplaced, that the new version replaces it
 * (`report_summary_replacements`). Records are facts about one group: they only grow (publish and import add them),
 * nothing rewrites them on delete, and they name versions by ID whether or not the version still exists.
 *
 * The current version of a group is the first, in `created_at DESC, id DESC` order, of the versions no record replaces.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { throughIndex } from "./database-schema.js";
import { compareSqlText } from "./sql-text-order.js";

/** The columns a version's group is made of, on a request, a summary and a record alike. Every comparison is `IS`. */
export const REPORT_GROUP_COLUMNS = ["project_id", "period", "range_from", "range_to", "calendar_key"] as const;

type ReportGroupColumn = (typeof REPORT_GROUP_COLUMNS)[number];
export type ReportGroup = Record<ReportGroupColumn, string | null>;

/** One record: `replaced_by_id` replaces `replaced_id`. */
export interface ReportReplacement {
  replaced_id: string;
  replaced_by_id: string;
}

/** SQL: the group columns of `left` equal those of `right` (aliases), every one compared with `IS`. */
export function sameReportGroupSql(left: string, right: string): string {
  return REPORT_GROUP_COLUMNS.map((column) => `${left}.${column} IS ${right}.${column}`).join(" AND ");
}

/** SQL: the group columns of `alias` equal the bound parameters, in `REPORT_GROUP_COLUMNS` order. */
export function reportGroupParametersSql(alias: string): string {
  return REPORT_GROUP_COLUMNS.map((column) => `${alias}.${column} IS ?`).join(" AND ");
}

/** The parameters of `reportGroupParametersSql`. */
export function reportGroupParameters(group: ReportGroup): Array<string | null> {
  return REPORT_GROUP_COLUMNS.map((column) => group[column]);
}

/**
 * SQL: a request later than `request` (alias) in (requested_at, id) order answers it: one of its group or, when it has
 * no calendar, one of any calendar of its project, period and dates. Its own group is one seek. The other calendars are
 * asked only for the newest request without one: each key is found from the one before it and asked with one seek, so no
 * request of another calendar is passed over.
 */
export function answeredReportRequestSql(request: string): string {
  const index = "idx_report_synthesis_requests_scope";
  const scope = (alias: string) =>
    REPORT_GROUP_COLUMNS.filter((column) => column !== "calendar_key")
      .map((column) => `${alias}.${column} IS ${request}.${column}`)
      .join(" AND ");
  const later = (alias: string) => `(${alias}.requested_at, ${alias}.id) > (${request}.requested_at, ${request}.id)`;
  const nextKey = (after: string) => `(SELECT n.calendar_key FROM ${throughIndex(index, "n")}
    WHERE ${scope("n")} AND n.calendar_key ${after} ORDER BY n.calendar_key LIMIT 1)`;
  return `(EXISTS (SELECT 1 FROM ${throughIndex(index, "b")}
      WHERE ${sameReportGroupSql("b", request)} AND ${later("b")})
    OR ${request}.calendar_key IS NULL AND EXISTS (
      WITH RECURSIVE calendars(key) AS (
        SELECT ${nextKey(">= ''")} UNION ALL SELECT ${nextKey("> calendars.key")} FROM calendars WHERE key IS NOT NULL)
      SELECT 1 FROM calendars CROSS JOIN ${throughIndex(index, "b")}
      WHERE ${scope("b")} AND b.calendar_key = calendars.key AND ${later("b")}))`;
}

/** The key of a stored calendar text: the group column a request and its versions carry. */
export function reportCalendarKey(calendarJson: string): string {
  return `c1:${createHash("sha256").update(calendarJson).digest("hex")}`;
}

/** A record's ID: the JSON array of its two ends, as SQL `json_array(replaced_id, replaced_by_id)` writes it. */
export function reportReplacementId(replacedId: string, replacedById: string): string {
  return JSON.stringify([replacedId, replacedById]);
}

/**
 * The versions of `ids` that no record replaces, in the order given. A version is replaced when an existing version
 * outside its own cycle of records can be reached from it along the records; an ID that is not in `ids` is passed
 * through (a record from it or to it still connects the versions around it). One iterative Tarjan pass over the IDs and
 * the records: strongly connected components complete sinks first, so each one knows whether it reaches a version by
 * the time it is closed. The store reads heads through `reportGroupUnreplaced`.
 *
 * `steps` is the pass's work, counted where it happens: one per turn of the walk (each edge followed, each node left)
 * and one per member and per edge as a component closes, so exactly 2 x (nodes + edges), nodes being the distinct IDs
 * of `ids` and `records`. Tests assert that closed form instead of a time.
 * @internal test-only
 */
export function unreplaced(
  ids: readonly string[],
  records: readonly ReportReplacement[],
): { heads: string[]; steps: number } {
  const index = new Map<string, number>();
  const node = (id: string): number => {
    let found = index.get(id);
    if (found === undefined) {
      found = index.size;
      index.set(id, found);
    }
    return found;
  };
  for (const id of ids) node(id);
  const versions = index.size;
  const edges: Array<[number, number]> = records.map((record) => [
    node(record.replaced_id),
    node(record.replaced_by_id),
  ]);
  const total = index.size;
  const outgoing: number[][] = Array.from({ length: total }, () => []);
  for (const [from, to] of edges) outgoing[from]!.push(to);

  const order = new Int32Array(total).fill(-1);
  const low = new Int32Array(total);
  const component = new Int32Array(total).fill(-1);
  const onStack = new Uint8Array(total);
  const stack: number[] = [];
  const holdsVersion: boolean[] = [];
  const reachesVersion: boolean[] = [];
  let next = 0;
  let steps = 0;
  for (let root = 0; root < total; root += 1) {
    if (order[root] !== -1) continue;
    const work: Array<[number, number]> = [[root, 0]];
    order[root] = low[root] = next++;
    stack.push(root);
    onStack[root] = 1;
    while (work.length > 0) {
      steps += 1;
      const frame = work[work.length - 1]!;
      const current = frame[0];
      const targets = outgoing[current]!;
      if (frame[1] < targets.length) {
        const target = targets[frame[1]++]!;
        if (order[target] === -1) {
          order[target] = low[target] = next++;
          stack.push(target);
          onStack[target] = 1;
          work.push([target, 0]);
        } else if (onStack[target]) {
          low[current] = Math.min(low[current]!, order[target]!);
        }
        continue;
      }
      work.pop();
      if (work.length > 0) {
        const parent = work[work.length - 1]![0];
        low[parent] = Math.min(low[parent]!, low[current]!);
      }
      if (low[current] !== order[current]) continue;
      const id = holdsVersion.length;
      const members: number[] = [];
      let member: number;
      do {
        member = stack.pop()!;
        onStack[member] = 0;
        component[member] = id;
        members.push(member);
      } while (member !== current);
      let holds = false;
      let reaches = false;
      for (const each of members) {
        steps += 1;
        if (each < versions) holds = true;
        for (const target of outgoing[each]!) {
          steps += 1;
          const other = component[target]!;
          if (other !== id && (holdsVersion[other] || reachesVersion[other])) reaches = true;
        }
      }
      holdsVersion.push(holds);
      reachesVersion.push(reaches);
    }
  }
  return { heads: ids.filter((id) => !reachesVersion[component[index.get(id)!]!]), steps };
}

/** The IDs of a group's versions in the one order, and the group's records. */
function readReportGroup(db: DatabaseSync, group: ReportGroup): { ids: string[]; records: ReportReplacement[] } {
  const parameters = reportGroupParameters(group);
  const ids = (
    db
      .prepare(
        `SELECT s.id FROM report_summaries s WHERE ${reportGroupParametersSql("s")}
         ORDER BY s.created_at DESC, s.id DESC`,
      )
      .all(...parameters) as Array<{ id: string }>
  ).map((row) => row.id);
  const records = db
    .prepare(
      `SELECT x.replaced_id, x.replaced_by_id FROM report_summary_replacements x
       WHERE ${reportGroupParametersSql("x")}`,
    )
    .all(...parameters) as unknown as ReportReplacement[];
  return { ids, records };
}

/** The current versions of a group (its unreplaced versions, newest first); the head is element 0. */
export function reportGroupUnreplaced(db: DatabaseSync, group: ReportGroup): string[] {
  const { ids, records } = readReportGroup(db, group);
  return unreplaced(ids, records).heads;
}

/**
 * The records 1.7's `is_current` flag stands for, in one group: when exactly one version is flagged and it is not the
 * latest by (created_at, id), every other version is replaced by it; otherwise none (the clock already ranks a flagged
 * latest version first, and two flags or none name no winner). The order is SQL's, compared on UTF-8 bytes. This
 * function reads one group as a whole, the one exception to "a conversion is a function of the row", and is the same
 * for the upgrade and a format-1 file.
 */
export function legacyReportReplacements(
  versions: ReadonlyArray<{ id: string; created_at: string; is_current: number | boolean }>,
): ReportReplacement[] {
  const flagged = versions.filter((version) => Number(version.is_current) === 1);
  if (flagged.length !== 1) return [];
  const winner = flagged[0]!;
  const later = (left: { id: string; created_at: string }, right: { id: string; created_at: string }) =>
    compareSqlText(left.created_at, right.created_at) || compareSqlText(left.id, right.id);
  if (versions.every((version) => version === winner || later(winner, version) > 0)) return [];
  return versions
    .filter((version) => version !== winner)
    .map((version) => ({ replaced_id: version.id, replaced_by_id: winner.id }));
}

/**
 * The fixed reason a request that was still open at the upgrade (or in a format-1 file) is closed with.
 * @internal test-only
 */
export const LEGACY_OPEN_REQUEST_REASON =
  "這個報告提煉請求在升級前尚未完成，沒有記錄它的日曆；請重新提煉 (legacy_open_request)。";

/**
 * A request row from before stored calendars (the upgrade, a file without a calendar): no zone, no calendar, and an
 * open request (pending or processing) failed with a fixed reason. A function of the row alone; it writes no clock.
 */
export function legacyReportRequest<T extends { status?: unknown }>(row: T): T {
  const open = row.status === "pending" || row.status === "processing";
  return {
    ...row,
    time_zone: null,
    calendar_json: null,
    calendar_key: null,
    ...(open ? { status: "failed", failure_reason: LEGACY_OPEN_REQUEST_REASON } : {}),
  };
}
