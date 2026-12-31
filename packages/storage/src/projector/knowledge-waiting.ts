/*
 * What each Knowledge waits for (#659), part of the path projection. For a Knowledge k:
 *   baseline(k) = its last confirmation or its creation, the later one
 *   latest(k) = max (completed_at, walk_seq) over the counted `session_paths` rows of k's project after baseline(k) that
 *               one of its patterns matches, k's own source Session left out
 *   possibly stale(k) <=> latest(k) exists
 *   previous(k) = the same maximum without the Session of latest(k): with none, that Session alone made k possibly stale
 *   reason(k) = 1 in doubt (`knowledge-feedback.ts`), else 2 possibly stale, else NULL; only an active Knowledge has one. 0 is free.
 *
 * One row per Knowledge. `derive` gives what the facts say of k alone, its patterns as they are compared included;
 * `latest_*` and `previous_*` are the aggregate of `session_paths` and those columns; `reason` and `at` are generated from
 * the row, so no write can leave them behind. A project and a Session are their `walk_seq`, as in `session_paths`.
 * Patterns are compared under the name and root of the project now, and the row holds the hash of those it was derived
 * under. Where the two differ the row waits in the queue to be derived again, and then it is found again whole
 * (`contextNow`). The two greatest are maintained as a materialized view keeps a maximum: a change that arrives is put in
 * its place, and only a Knowledge that lost one of the two is found again, all of a slice together at its end. Until then
 * its places may be wrong and are maintained as if they were right, since `findAgain` starts from nothing.
 */
import { createHash } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import { KNOWLEDGE_STATUSES, MAX_APPLIES_TO_ENTRIES } from "@work-intelligence/core";
import { appliesToAnchor, appliesToLookupKeys, segmentsOf } from "../applies-to-keys.js";
import { compileAppliesTo, type AppliesToMatcher } from "../applies-to-match.js";
import { byRowid, throughIndex } from "../database-schema.js";
import { DOUBTED_AT_SQL, LAST_CONFIRMATION_SQL, lastConfirmationOf } from "../knowledge-feedback.js";
import { rebound, type PrepareOnce } from "../prepared-statements.js";
import { idListJson, SESSION_COLUMN_SQL } from "../query/single-candidate.js";
import { normalizePath, prefixKey, type PathContext } from "../search-text.js";
import { NEWEST_FIRST_SQL, ofPathRowId, pathsOfSession } from "../session-path-rows.js";
import { compareSqlText } from "../sql-text-order.js";
import { CELLS } from "../stored-cells.js";
import type { PathHash } from "./path-hash.js";
import type { ProjectionRow } from "./projector.js";
import { projectionValue } from "./row-difference.js";
import type { PathRow } from "./session-paths.js";

/** Of the newest changes of a path at most one is a Knowledge's own, as a Session has one counted row per path. */
const CHANGES_PER_PATH_LIMIT = 3;

/** More anchors than a rule may be written with are compared in memory, where the cost does not follow their number. */
const ANCHORS_IN_SQL = MAX_APPLIES_TO_ENTRIES;

/** Bytes of a sha256 that tell one name and root of a project from another. */
const CONTEXT_HASH_BYTES = 8;

/** The columns this file writes; `derive` gives the others. */
export const LATEST_COLUMNS = ["latest_at", "latest_walk_seq", "previous_at", "previous_walk_seq"] as const;

/** A Session, by its `walk_seq`, at its place in the order of `session_paths`: its completion time, then that number. */
interface Change {
  readonly at: number;
  readonly seq: number;
}

interface Held {
  readonly latest?: Change;
  readonly previous?: Change;
}

/** The facts of one Knowledge row that `waitingRow` reads, for a FROM with the row as `k` and its project as `p`. */
export const WAITING_FACTS_SQL = `k.project_id, k.status, k.walk_seq, k.created_at,
  ${SESSION_COLUMN_SQL("k", "walk_seq")} AS own_walk_seq, p.walk_seq AS project, p.name AS project_name, p.root_path, ${LAST_CONFIRMATION_SQL("k")}, ${DOUBTED_AT_SQL("k")} AS doubted_at`;

/** What `baselineOf` reads. */
export interface BaselineFacts {
  readonly created_at: string;
  readonly last_confirmation: string | null;
}

export interface WaitingFacts extends BaselineFacts {
  readonly project_id: string;
  readonly status: string;
  readonly walk_seq: number;
  readonly own_walk_seq: number | null;
  readonly project: number;
  readonly project_name: string;
  readonly root_path: string;
  readonly doubted_at: string | null;
}

export interface PatternRow {
  readonly walk_seq: number;
  readonly knowledge_id: string;
  readonly project: number;
  readonly project_id: string;
  readonly own_walk_seq: number | null;
  readonly project_name: string;
  readonly root_path: string;
  readonly patterns_json: string;
  readonly baseline_at: number;
}

/** The columns of one place are all set or all NULL. */
type SlotRow<Slot extends string> = { [Column in `${Slot}_at` | `${Slot}_walk_seq`]: number | null };
type HeldRow = PatternRow & SlotRow<"latest"> & SlotRow<"previous">;

/** A Knowledge ready to be compared. */
export interface Subject {
  readonly id: string;
  /** Its `walk_seq`, the key of its row. */
  readonly seq: number;
  readonly project: number;
  readonly projectId: string;
  /** The `walk_seq` of its own source Session. */
  readonly ownSeq: number | null;
  readonly context: PathContext;
  readonly patterns: readonly string[];
  readonly baseline: number;
  /** Takes a path as `normalizePath` gives it for the context. */
  readonly matches: AppliesToMatcher;
}

/** What the latest change is found by, less the project: a Knowledge never moves, and no `walk_seq` is given twice. */
const COMPARED_COLUMNS = ["own_walk_seq", "context", "patterns_json"];
/** The columns `toSubject` reads, of the row as `w` and its project as `p` (`PROJECT_OF_ROW`). */
export const PATTERN_ROW_SQL = `w.walk_seq, w.knowledge_id, w.project, w.own_walk_seq, w.patterns_json, w.baseline_at,
  p.id AS project_id, p.name AS project_name, p.root_path`;
/** Joined after the row. A project deleted meanwhile leaves none: the row goes when its own deletion is applied. */
export const PROJECT_OF_ROW = `CROSS JOIN ${throughIndex("ux_projects_walk_seq", "p")} ON p.walk_seq = w.project`;
const HELD_ROW_SQL = `${PATTERN_ROW_SQL}, ${LATEST_COLUMNS.map((column) => `w.${column}`).join(", ")}`;

/** What a row keeps of the name and root its patterns were cut by. @internal test-only */
export function contextHash({ name, rootPath }: PathContext): Uint8Array<ArrayBuffer> {
  return new Uint8Array(
    createHash("sha256")
      .update(`${prefixKey(name)}\0${prefixKey(rootPath)}`, "utf8")
      .digest()
      .subarray(0, CONTEXT_HASH_BYTES),
  );
}

function heldOf(row: HeldRow): Held {
  const { latest_walk_seq: latest, previous_walk_seq: previous } = row;
  return {
    ...(latest === null ? {} : { latest: { at: row.latest_at!, seq: latest } }),
    ...(previous === null ? {} : { previous: { at: row.previous_at!, seq: previous } }),
  };
}

/** The change of a Session put in its place, in the stead of the one held of the same Session; none up to the baseline. */
function withChange(held: Held, change: Change, baseline: number): Held {
  if (change.at <= baseline) return held;
  const others = [held.latest, held.previous].filter((each) => each !== undefined && each.seq !== change.seq);
  const [latest, previous] = [change, ...(others as Change[])].sort((a, b) => b.at - a.at || b.seq - a.seq);
  return { latest: latest!, ...(previous ? { previous } : {}) };
}

/** The entries of an `appliesTo` that are text, as the paths of the project are compared with them. */
function patternsOf(context: PathContext, entries: readonly unknown[]): string[] {
  const patterns = new Set(
    entries.flatMap((entry) => (typeof entry === "string" ? normalizePath(entry, [context]) || [] : [])),
  );
  return [...patterns].sort(compareSqlText);
}

/** baseline(k), as a time. */
export function baselineOf(facts: BaselineFacts): number {
  const confirmedAt = lastConfirmationOf(facts).at;
  return Math.max(Date.parse(facts.created_at), confirmedAt === null ? -Infinity : Date.parse(confirmedAt));
}

/** The derived columns of one Knowledge; entries that are no text match nothing. */
export function waitingRow(id: string, facts: WaitingFacts, entries: readonly unknown[]): ProjectionRow {
  const context = { name: facts.project_name, rootPath: facts.root_path };
  return {
    walk_seq: facts.walk_seq,
    knowledge_id: id,
    project: facts.project,
    active: facts.status === "active" ? 1 : 0,
    own_walk_seq: facts.own_walk_seq,
    context: contextHash(context),
    patterns_json: JSON.stringify(patternsOf(context, entries)),
    baseline_at: baselineOf(facts),
    doubted_at: facts.doubted_at === null ? null : Date.parse(facts.doubted_at),
  };
}

export function toSubject(row: PatternRow): Subject {
  const patterns = projectionValue(
    "knowledge_waiting.patterns_json",
    CELLS.knowledge_waiting.patterns_json,
    row.patterns_json,
  );
  // Long patterns cost more to compile than to key, and most rules are never compared with a path.
  let matchers: AppliesToMatcher[] | undefined;
  return {
    id: row.knowledge_id,
    seq: row.walk_seq,
    project: row.project,
    projectId: row.project_id,
    ownSeq: row.own_walk_seq,
    context: { name: row.project_name, rootPath: row.root_path },
    patterns,
    baseline: row.baseline_at,
    matches: (path, budget) =>
      (matchers ??= patterns.map((pattern) => compileAppliesTo(pattern))).some((matches) => matches(path, budget)),
  };
}

/** An `appliesTo` that is not stored yet, compared as a stored one is. */
export function subjectOf(project: PathContext, entries: readonly string[]): Subject {
  return toSubject({
    walk_seq: 0,
    knowledge_id: "",
    project: 0,
    project_id: "",
    own_walk_seq: null,
    project_name: project.name,
    root_path: project.rootPath,
    patterns_json: JSON.stringify(patternsOf(project, entries)),
    baseline_at: 0,
  });
}

/**
 * What a project's paths and patterns are compared by now; undefined once it is deleted. The rows derived under another
 * name or root lose their hash: whatever a rename back makes of the project, their next derivation differs from them, and
 * they are found again. Two seeks while there are none.
 */
function contextNow(prepare: PrepareOnce, project: number): PathContext | undefined {
  const context = prepare(
    `SELECT p.name, p.root_path AS rootPath FROM ${throughIndex("ux_projects_walk_seq", "p")} WHERE p.walk_seq = ?`,
  ).get(project) as PathContext | undefined;
  if (!context) return undefined;
  for (const other of ["<", ">"]) {
    prepare(
      `UPDATE knowledge_waiting SET context = NULL WHERE walk_seq IN (
         SELECT w.walk_seq FROM ${throughIndex("idx_knowledge_waiting_context", "w")}
         WHERE w.project = ? AND w.context ${other} ?)`,
    ).run(project, contextHash(context));
  }
  return context;
}

/** The Knowledge of a project that match one of `paths` (path keys), through the pattern keys: O(candidates x paths). */
function matching(
  prepare: PrepareOnce,
  { project, paths, context }: { project: number; paths: readonly string[]; context: PathContext },
): Array<Subject & { held: Held }> {
  const compared = paths.map((path) => normalizePath(path, [context]));
  const rows = prepare(
    `SELECT ${HELD_ROW_SQL}
       FROM (SELECT DISTINCT a.knowledge_id AS id
             FROM json_each(?) AS wanted CROSS JOIN ${throughIndex("idx_knowledge_applies_key", "a")}
               ON a.key_hash = wanted.value AND a.status IN (${KNOWLEDGE_STATUSES.map(() => "?").join(", ")})
                 AND a.project = ${rebound()}) AS candidate
       CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_waiting_1", "w")} ON w.knowledge_id = candidate.id
       ${PROJECT_OF_ROW}`,
  ).all(
    JSON.stringify([...new Set(appliesToLookupKeys(compared, [context]))]),
    ...KNOWLEDGE_STATUSES,
    project,
  ) as unknown as HeldRow[];
  return rows.flatMap((row) => {
    const subject = toSubject(row);
    if (!compared.some((path) => subject.matches(path))) return [];
    return [{ ...subject, held: heldOf(row) }];
  });
}

/** Writes what each Knowledge holds, those that hold it already left alone: one statement, whatever their number. */
function store(prepare: PrepareOnce, held: ReadonlyMap<number, Held>): void {
  if (held.size === 0) return;
  const rows = [...held].map(([seq, { latest, previous }]) => [
    seq,
    ...[latest, previous].flatMap((change) => [change?.at ?? null, change?.seq ?? null]),
  ]);
  const valueOf = (index: number) => `json_extract(held.value, '$[${index + 1}]')`;
  prepare(
    `UPDATE knowledge_waiting AS w SET ${LATEST_COLUMNS.map((column, index) => `${column} = ${valueOf(index)}`).join(", ")}
     FROM json_each(?) AS held WHERE w.walk_seq = json_extract(held.value, '$[0]')
       AND (${LATEST_COLUMNS.map((column, index) => `w.${column} IS NOT ${valueOf(index)}`).join(" OR ")})`,
  ).run(JSON.stringify(rows));
}

/**
 * The subjects a path (as `normalizePath` gives it) may match, by their patterns' anchors: `matches` holds only where
 * the pattern is a run of the path's segments, the path is the pattern's tail or a glob covers it, and in each the
 * anchor is a segment of the path. Patterns and paths are both of that form, so no context is left to cut and equal
 * segments are equal text.
 */
function subjectIndex(subjects: readonly Subject[]): (path: string) => Iterable<Subject> {
  const anchors = new Map<string, Set<Subject>>();
  for (const subject of subjects) {
    for (const anchor of new Set(subject.patterns.map(appliesToAnchor))) {
      const held = anchors.get(anchor);
      if (held) held.add(subject);
      else anchors.set(anchor, new Set([subject]));
    }
  }
  return (path) => {
    const found = new Set(anchors.get(""));
    for (const segment of segmentsOf(path)) for (const subject of anchors.get(segment) ?? []) found.add(subject);
    return found;
  };
}

/**
 * What a path key holds when one of `subjects` matches the path, as an SQL condition with its parameters:
 *   matches(P, path) => anchor(P) is a segment of the path (`subjectIndex`) => anchor(P) is a substring of its key
 * since `normalizePath` only cuts the ends off a key, which `pathKey` leaves as it is. A pattern without an anchor may
 * match any path, so with one the condition holds always.
 */
export function mayMatchSql(key: string, subjects: readonly Subject[]): { sql: string; anchors: readonly string[] } {
  const anchors = [...new Set(subjects.flatMap(({ patterns }) => patterns.map(appliesToAnchor)))];
  if (anchors.length === 0 || anchors.length > ANCHORS_IN_SQL || anchors.includes(""))
    return { sql: "TRUE", anchors: [] };
  return { sql: `(${anchors.map(() => `instr(${key}, ?)`).join(" OR ")})`, anchors };
}

/**
 * The paths of a project that a subject matches, the newest change first (`path_stats.last_changed_at` bounds every
 * change of a path), each with the subjects that still need a path of that bound; it ends when none does. A subject that
 * needs one no more never does again. The subjects are of one project. O(the paths passed + the
 * matches), at worst every distinct path, whatever the number of subjects.
 *
 * With `since`, a time up to which no subject ever needs a path, the statement itself ends there and passes over the
 * paths that cannot match. A caller whose need rises as it reads gives none: a path passed over could not end the walk.
 */
export function* matchedPaths(
  db: DatabaseSync,
  subjects: readonly Subject[],
  needs: (subject: Subject, bound: number) => boolean,
  since?: number,
): Generator<{ readonly key: string; readonly path: string; readonly matched: readonly Subject[] }> {
  const { project, context } = subjects[0]!;
  const { sql, anchors } = mayMatchSql("p.path_key", subjects);
  const paths = db
    .prepare(
      `SELECT p.path_key, p.last_changed_at FROM ${throughIndex("idx_path_stats_newest", "p")}
       WHERE p.project = ${rebound()} ${since === undefined ? "" : `AND p.last_changed_at > ? AND ${sql}`}
       ORDER BY p.last_changed_at DESC`,
    )
    .iterate(project, ...(since === undefined ? [] : [since, ...anchors])) as Iterable<{
    path_key: string;
    last_changed_at: number;
  }>;
  // Keyed at the first path: a project without any costs its long patterns nothing.
  let candidatesOf: ReturnType<typeof subjectIndex> | undefined;
  const open = new Set(subjects);
  for (const { path_key: key, last_changed_at: bound } of paths) {
    for (const subject of open) {
      if (needs(subject, bound)) break;
      open.delete(subject);
    }
    if (open.size === 0) return;
    const path = normalizePath(key, [context]);
    candidatesOf ??= subjectIndex(subjects);
    const matched = [...candidatesOf(path)].filter((subject) => needs(subject, bound) && subject.matches(path));
    if (matched.length > 0) yield { key, path, matched };
  }
}

/** A path whose newest change is before this time changes nothing of what the subject has. */
function neededFrom({ baseline }: Subject, held: Held | undefined): number {
  return held?.previous?.at ?? baseline + 1;
}

/**
 * What every subject of one project holds, in one walk of the project's paths, the newest first: it ends
 * at the first path older than what each of them still needs (the stopping rule of Fagin's threshold algorithm, with
 * one sorted list). What a subject needs only rises, so one passed is never looked at again.
 */
function findLatest(db: DatabaseSync, hash: PathHash, subjects: readonly Subject[]): Map<Subject, Held> {
  const { project, projectId } = subjects[0]!;
  const newestOf = db.prepare(
    `SELECT sp.completed_at AS at, sp.session_walk_seq AS seq FROM ${throughIndex("idx_session_paths_key", "sp")}
     WHERE sp.key_hash = ${rebound()} AND sp.counted = 1 AND sp.project = ${rebound()} AND sp.path_key = ${rebound()}
     ${NEWEST_FIRST_SQL} LIMIT ${rebound()}`,
  );
  const found = new Map<Subject, Held>();
  const needs = (subject: Subject, bound: number): boolean => bound >= neededFrom(subject, found.get(subject));
  for (const { key, matched } of matchedPaths(db, subjects, needs)) {
    const changes = newestOf.all(hash(projectId, key), project, key, CHANGES_PER_PATH_LIMIT) as unknown as Change[];
    for (const subject of matched) {
      for (const change of changes) {
        if (change.seq === subject.ownSeq) continue;
        found.set(subject, withChange(found.get(subject) ?? {}, change, subject.baseline));
      }
    }
  }
  return found;
}

/** The subjects one walk of `matchedPaths` can serve together. */
export function walkGroups(subjects: readonly Subject[]): Subject[][] {
  const groups = new Map<number, Subject[]>();
  for (const subject of subjects) {
    const group = groups.get(subject.project);
    if (group) group.push(subject);
    else groups.set(subject.project, [subject]);
  }
  return [...groups.values()];
}

/** What each of these Knowledge holds, from the rows of `session_paths` alone: one walk for all of a project. */
export function findAgain(db: DatabaseSync, hash: PathHash, seqs: Iterable<number>): void {
  const rows = db
    .prepare(
      `SELECT ${PATTERN_ROW_SQL} FROM json_each(?) AS ids
       CROSS JOIN ${byRowid("knowledge_waiting", "w")} ON w.walk_seq = ids.value ${PROJECT_OF_ROW}`,
    )
    .all(idListJson(seqs)) as unknown as PatternRow[];
  const subjects = rows.map(toSubject);
  const held = new Map<number, Held>(subjects.map(({ seq }) => [seq, {}]));
  for (const group of walkGroups(subjects.filter(({ patterns }) => patterns.length > 0)))
    for (const [{ seq }, found] of findLatest(db, hash, group)) held.set(seq, found);
  store((sql) => db.prepare(sql), held);
}

/**
 * After the derived columns of a Knowledge changed: those to find again. What it is compared by makes its changes other
 * ones, and an earlier baseline can bring back one that was not kept; a later one only drops those up to it.
 */
export function afterWaitingRow(
  prepare: PrepareOnce,
  removed: readonly ProjectionRow[],
  added: readonly ProjectionRow[],
): number[] {
  const before = new Map(removed.map((row) => [row.walk_seq, row]));
  const rows = added as unknown as Array<ProjectionRow & PatternRow>;
  for (const slot of ["latest", "previous"]) {
    const drop = prepare(
      `UPDATE knowledge_waiting SET ${slot}_at = NULL, ${slot}_walk_seq = NULL
       WHERE walk_seq = ? AND ${slot}_at <= baseline_at`,
    );
    for (const row of rows) drop.run(row.walk_seq);
  }
  const again = rows.filter((row) => {
    const old = before.get(row.walk_seq);
    if (!old || COMPARED_COLUMNS.some((column) => !isDeepStrictEqual(old[column], row[column]))) return true;
    return row.baseline_at < (old.baseline_at as number);
  });
  return again.map((row) => row.walk_seq);
}

/**
 * After the `session_paths` rows of one Session changed: the Knowledge to find again. Every one the arrived rows match
 * takes this Session in at its place; of those that had it, the ones it no longer holds at the same place are returned.
 * All rows of a Session share its place in the order.
 */
export function afterSessionPaths(
  prepare: PrepareOnce,
  removed: readonly PathRow[],
  added: readonly PathRow[],
): number[] {
  const arrived = added.filter(({ counted }) => counted);
  const left = removed.find(({ counted }) => counted);
  const first = arrived[0];
  const context = first && contextNow(prepare, first.project);
  if (left && left.project !== first?.project) contextNow(prepare, left.project);
  if (context) {
    const change = { at: first.completed_at, seq: ofPathRowId(first.id).walkSeq };
    const paths = arrived.map((row) => row.path_key);
    const placed = new Map<number, Held>();
    for (const subject of matching(prepare, { project: first.project, paths, context })) {
      const { seq, ownSeq, held, baseline } = subject;
      const before = [held.latest, held.previous].find((each) => each?.seq === change.seq);
      // Gone back in time, another Session may be before it: `lostBy` finds the old place gone.
      if (ownSeq === change.seq || (before && before.at > change.at)) continue;
      placed.set(seq, withChange(held, change, baseline));
    }
    store(prepare, placed);
  }
  return left ? lostBy(prepare, ofPathRowId(left.id).walkSeq) : [];
}

/** The Knowledge that hold the Session, but whose patterns match none of its present rows at that place. */
function lostBy(prepare: PrepareOnce, session: number): number[] {
  const holding = (column: string, index: Parameters<typeof throughIndex>[0]) =>
    prepare(
      `SELECT ${HELD_ROW_SQL} FROM ${throughIndex(index, "w")} ${PROJECT_OF_ROW} WHERE w.${column} = ${rebound()}`,
    ).all(session) as unknown as HeldRow[];
  const holders = [
    ...holding("latest_walk_seq", "idx_knowledge_waiting_latest_session"),
    ...holding("previous_walk_seq", "idx_knowledge_waiting_previous_session"),
  ];
  if (holders.length === 0) return [];
  const rows = prepare(
    `SELECT sp.project, sp.path_key, sp.completed_at AS at
       FROM ${byRowid("session_paths", "sp")} WHERE ${pathsOfSession("?1")} AND sp.counted = 1`,
  ).all(session) as Array<{ project: number; path_key: string; at: number }>;
  return holders.flatMap((holder) => {
    const subject = toSubject(holder);
    const { latest, previous } = heldOf(holder);
    const { at } = (latest?.seq === session ? latest : previous)!;
    const holds = rows.some(
      (row) =>
        row.project === subject.project &&
        row.at === at &&
        subject.matches(normalizePath(row.path_key, [subject.context])),
    );
    return holds ? [] : [subject.seq];
  });
}
