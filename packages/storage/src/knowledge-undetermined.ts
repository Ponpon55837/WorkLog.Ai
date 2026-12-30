/*
 * How many Sessions nobody can tell to be about a Knowledge or not, while the path projection lacks some (#659):
 *   undetermined(k) = |U(k) ∩ Later(k) \ Known(k)|
 *   Later(k) = the live Sessions of k's project completed after baseline(k), k's own source left out
 *   U(k) = those the projection has queued or passed over; every one of the project while k itself, or the name and root
 *          its paths are compared by, is not applied
 *   Known(k) = those the reminder names already
 * The baseline is read from the facts, as the projection's own copy may be the one that is behind.
 */
import type { DatabaseSync } from "node:sqlite";
import { parseInstant } from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { LAST_CONFIRMATION_SQL } from "./knowledge-feedback.js";
import { baselineOf, type BaselineFacts } from "./projector/knowledge-waiting.js";
import { queuedAbove } from "./projector/projector.js";
import { SESSION_PATHS } from "./projector/session-paths.js";
import { byIdList, idListJson, SESSION_COLUMN_SQL } from "./query/single-candidate.js";

/** A Knowledge with the Sessions its reminder names already. */
export interface CountedKnowledge {
  readonly id: string;
  readonly projectId: string;
  /** By `walk_seq`. */
  readonly later: Iterable<number>;
  /** By id. */
  readonly conflicts: readonly string[];
}

interface SessionRow {
  readonly id: string;
  readonly project_id: string;
  readonly completed_at: string;
  readonly walk_seq: number;
}

/** What the projection has not applied, or passed over. */
interface Unsettled {
  readonly sessions: ReadonlySet<string>;
  readonly knowledge: ReadonlySet<string>;
  readonly projects: ReadonlySet<string>;
}

/** A completion time that is no instant is not known to be earlier than anything. */
const timeOf = (text: string) => (parseInstant(text) === text ? Date.parse(text) : Infinity);

/** Sessions by completion: how many are later than a time is one binary search. */
class CompletionTimes {
  private readonly at: ReadonlyMap<number, number>;
  private readonly sorted: Float64Array;

  /** Each Session by its `walk_seq` with its time; of one given twice the last counts. */
  public constructor(times: Iterable<readonly [number, number]>) {
    this.at = new Map(times);
    this.sorted = Float64Array.from(this.at.values()).sort();
  }

  /** How many are later than `time`, those of `except` left out. */
  public after(time: number, except: ReadonlySet<number>): number {
    let [low, high] = [0, this.sorted.length];
    while (low < high) {
      const middle = (low + high) >>> 1;
      if (this.sorted[middle]! > time) high = middle;
      else low = middle + 1;
    }
    let count = this.sorted.length - low;
    for (const seq of except) if ((this.at.get(seq) ?? -Infinity) > time) count -= 1;
    return count;
  }
}

function unsettledOf(db: DatabaseSync): Unsettled {
  const { name, entityTypes } = SESSION_PATHS;
  const rows = db
    .prepare(
      // `UNION` would walk the whole queue in the order of its key to tell equal rows; the sets below hold each once.
      `SELECT entity_type, entity_id FROM record_changes
         WHERE ${queuedAbove(entityTypes, "(SELECT last_revision FROM projection_state WHERE name = ?)")}
       UNION ALL SELECT entity_type, entity_id FROM projection_skips WHERE name = ?
       UNION ALL SELECT entity_type, entity_id FROM projection_walks WHERE name = ?`,
    )
    .all(name, ...entityTypes, name, name) as Array<{ entity_type: string; entity_id: string }>;
  const ofType = (type: string) => new Set(rows.flatMap((row) => (row.entity_type === type ? [row.entity_id] : [])));
  return { sessions: ofType("session"), knowledge: ofType("knowledge"), projects: ofType("project_path_inputs") };
}

function liveSessions(db: DatabaseSync, ids: readonly string[]): SessionRow[] {
  if (ids.length === 0) return [];
  return db
    .prepare(
      `SELECT s.id, s.project_id, s.completed_at, s.walk_seq
       FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value WHERE s.voided_at IS NULL`,
    )
    .all(idListJson(ids)) as unknown as SessionRow[];
}

/** The time of every live Session of a project after `time`, from the index alone. */
function timesAfter(db: DatabaseSync, projectId: string, time: number): Array<[number, number]> {
  const rows = db
    .prepare(
      `SELECT s.completed_at, s.walk_seq FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
       WHERE s.project_id = ? AND s.voided_at IS NULL AND s.completed_at > ?`,
    )
    .all(projectId, new Date(time).toISOString()) as Array<Pick<SessionRow, "walk_seq" | "completed_at">>;
  return rows.map((row) => [row.walk_seq, Date.parse(row.completed_at)]);
}

function factsOf(db: DatabaseSync, ids: readonly string[]) {
  const rows = db
    .prepare(
      `SELECT k.id, k.created_at, ${SESSION_COLUMN_SQL("k", "walk_seq")} AS own_walk_seq, ${LAST_CONFIRMATION_SQL("k")}
       FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`,
    )
    .all(idListJson(ids)) as unknown as Array<BaselineFacts & { id: string; own_walk_seq: number | null }>;
  return new Map(rows.map((row) => [row.id, { baseline: baselineOf(row), own: row.own_walk_seq }]));
}

/**
 * Of each Knowledge, in the caller's snapshot, while the projection's rows may be read (`isIndexUnreadable`). With Q
 * changes queued and S passed over, U Sessions among them, N later Sessions of the projects where every one counts, and
 * L Sessions the K reminders name already, each reminder's own counted:
 * O(Q + S + L + (U + N) log (U + N) + K log (U + N)) in a fixed number of statements and one per such project.
 */
export function countUndetermined(db: DatabaseSync, items: readonly CountedKnowledge[]): Map<string, number> {
  const unsettled = unsettledOf(db);
  const facts = factsOf(
    db,
    items.map(({ id }) => id),
  );
  const conflicting = items.flatMap(({ conflicts }) => conflicts);
  const read = liveSessions(db, [...new Set([...unsettled.sessions, ...conflicting])]);
  const seqOf = new Map(read.map((row) => [row.id, row.walk_seq]));
  const projects = new Map<string, { own: CountedKnowledge[]; waiting: Array<readonly [number, number]> }>();
  for (const item of items) {
    if (!facts.has(item.id)) continue;
    const project = projects.get(item.projectId);
    if (project) project.own.push(item);
    else projects.set(item.projectId, { own: [item], waiting: [] });
  }
  for (const row of read) {
    if (unsettled.sessions.has(row.id))
      projects.get(row.project_id)?.waiting.push([row.walk_seq, timeOf(row.completed_at)]);
  }
  const counts = new Map<string, number>();
  for (const [projectId, { own, waiting }] of projects) {
    const isBlind = ({ id }: CountedKnowledge) => unsettled.projects.has(projectId) || unsettled.knowledge.has(id);
    const since = own.filter(isBlind).reduce((least, { id }) => Math.min(least, facts.get(id)!.baseline), Infinity);
    const some = new CompletionTimes(waiting);
    const every = since === Infinity ? some : new CompletionTimes([...timesAfter(db, projectId, since), ...waiting]);
    for (const item of own) {
      const { baseline, own: source } = facts.get(item.id)!;
      const known = new Set([...item.later, ...item.conflicts.flatMap((id) => seqOf.get(id) ?? [])]);
      if (source !== null) known.add(source);
      counts.set(item.id, (isBlind(item) ? every : some).after(baseline, known));
    }
  }
  return counts;
}
