/*
 * What each Knowledge waits for (#659), part of the path projection. For a Knowledge k:
 *   baseline(k) = its last confirmation or its creation, the later one
 *   latest(k) = max (completed_at, walk_seq) over the counted `session_paths` rows of k's project after baseline(k) that
 *               one of its patterns matches, k's own source Session left out
 *   possibly stale(k) <=> latest(k) exists
 *   previous(k) = the same maximum without the Session of latest(k): with none, that Session alone made k possibly stale
 *   reason(k) = 1 contradicted, else 2 possibly stale, else NULL; only an active Knowledge has one. 0 is free.
 *
 * One row per Knowledge. `derive` gives what the facts say of k alone, its patterns, project name and root included;
 * `latest_*` and `previous_*` are the aggregate of `session_paths` and those stored columns, never of the facts, which
 * may be ahead of the queue; `reason` and `at` are generated from the row, so no write can leave them behind. A project
 * and a Session are their `walk_seq`, as in `session_paths`. The two greatest are maintained as a materialized view keeps
 * a maximum: a change that arrives is put in its place, and only a Knowledge that lost one of the two is found again, all
 * of a slice together at its end. Until then its places may be wrong and are maintained as if they were right, since
 * `findAgain` starts from nothing.
 */
import type { DatabaseSync } from "node:sqlite";
import { KNOWLEDGE_STATUSES, pathExact, pathKey } from "@work-intelligence/core";
import { appliesToEntrySegments, appliesToLookupKeys, segmentsOf } from "../applies-to-keys.js";
import { compileAppliesTo, type AppliesToMatcher } from "../applies-to-match.js";
import { byRowid, throughIndex } from "../database-schema.js";
import { DOUBTED_AT_SQL, LAST_CONFIRMATION_SQL, lastConfirmationOf } from "../knowledge-feedback.js";
import { idListJson, SESSION_COLUMN_SQL } from "../query/single-candidate.js";
import { normalizePath, type PathContext } from "../search-text.js";
import { NEWEST_FIRST_SQL, ofPathRowId, pathsOfSession } from "../session-path-rows.js";
import { compareSqlText } from "../sql-text-order.js";
import type { PathHash } from "./path-hash.js";
import type { ProjectionRow } from "./projector.js";
import type { PathRow } from "./session-paths.js";

/** Of the newest changes of a path at most one is a Knowledge's own, as a Session has one counted row per path. */
const CHANGES_PER_PATH_LIMIT = 3;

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

export interface WaitingFacts {
  readonly project_id: string;
  readonly status: string;
  readonly walk_seq: number;
  readonly created_at: string;
  readonly own_walk_seq: number | null;
  readonly project: number;
  readonly project_name: string;
  readonly root_path: string;
  readonly last_confirmation: string | null;
  readonly doubted_at: string | null;
}

export interface PatternRow {
  readonly walk_seq: number;
  readonly knowledge_id: string;
  readonly project: number;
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
  /** The `walk_seq` of its own source Session. */
  readonly ownSeq: number | null;
  readonly context: PathContext;
  readonly patterns: readonly string[];
  readonly baseline: number;
  /** Takes a path in the form of `comparable`. */
  readonly matches: AppliesToMatcher;
}

/** What the latest change is found by. */
const COMPARED_COLUMNS = ["walk_seq", "project", "own_walk_seq", "project_name", "root_path", "patterns_json"];
/** The columns `toSubject` reads, of the row as `w`. */
export const PATTERN_ROW_SQL = ["knowledge_id", ...COMPARED_COLUMNS, "baseline_at"]
  .map((column) => `w.${column}`)
  .join(", ");
const HELD_ROW_SQL = `${PATTERN_ROW_SQL}, ${LATEST_COLUMNS.map((column) => `w.${column}`).join(", ")}`;

/** Both sides of the comparison take this one form: the path key, then the search's rules for root, name and anchor. */
export function comparable(text: string, context: PathContext): string {
  return normalizePath(pathKey(text), [context]);
}

/** What a project's paths and patterns are cut by, in the form of `comparable`. */
export function comparedContext({ name, rootPath }: PathContext): PathContext {
  return { name: pathKey(name), rootPath: pathKey(rootPath) };
}

/** A path as a Session lists it, in the form its row of `session_paths` is compared in; empty when it is no path. */
export function comparableFile(spelling: string, context: PathContext): string {
  const exact = pathExact(spelling);
  return exact === undefined ? "" : comparable(exact, context);
}

function isNewer(change: Change, than: Change | undefined): boolean {
  return !than || change.at > than.at || (change.at === than.at && change.seq > than.seq);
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

/** What the paths of a project are compared by: its name and root, and the entries of an `appliesTo` that are text. */
function comparedBy(project: PathContext, entries: readonly unknown[]): { context: PathContext; patterns: string[] } {
  const context = comparedContext(project);
  const patterns = new Set(
    entries.flatMap((entry) => (typeof entry === "string" ? comparable(entry, context) || [] : [])),
  );
  return { context, patterns: [...patterns].sort(compareSqlText) };
}

/** The derived columns of one Knowledge; entries that are no text match nothing. */
export function waitingRow(id: string, facts: WaitingFacts, entries: readonly unknown[]): ProjectionRow {
  const { context, patterns } = comparedBy({ name: facts.project_name, rootPath: facts.root_path }, entries);
  const confirmedAt = lastConfirmationOf(facts).at;
  return {
    walk_seq: facts.walk_seq,
    knowledge_id: id,
    project: facts.project,
    active: facts.status === "active" ? 1 : 0,
    own_walk_seq: facts.own_walk_seq,
    project_name: context.name,
    root_path: context.rootPath,
    patterns_json: JSON.stringify(patterns),
    baseline_at: Math.max(Date.parse(facts.created_at), confirmedAt === null ? -Infinity : Date.parse(confirmedAt)),
    doubted_at: facts.doubted_at === null ? null : Date.parse(facts.doubted_at),
  };
}

export function toSubject(row: PatternRow): Subject {
  const patterns = JSON.parse(row.patterns_json) as string[];
  // Long patterns cost more to compile than to key, and most rules are never compared with a path.
  let matchers: AppliesToMatcher[] | undefined;
  return {
    id: row.knowledge_id,
    seq: row.walk_seq,
    project: row.project,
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
  const { context, patterns } = comparedBy(project, entries);
  return toSubject({
    walk_seq: 0,
    knowledge_id: "",
    project: 0,
    own_walk_seq: null,
    project_name: context.name,
    root_path: context.rootPath,
    patterns_json: JSON.stringify(patterns),
    baseline_at: 0,
  });
}

/**
 * The names and roots the rows of a project were derived with: one, or more while a rename is being taken in. Two seeks
 * per context: SQLite bounds a range by the first column alone of `(project_name, root_path) > (?, ?)`, which would
 * read every row of the context again.
 */
function contextsOf(db: DatabaseSync, project: number): PathContext[] {
  const after = (condition: string) =>
    db.prepare(
      `SELECT w.project_name AS name, w.root_path AS rootPath FROM ${throughIndex("idx_knowledge_waiting_context", "w")}
       WHERE w.project = ? AND ${condition} ORDER BY w.project_name, w.root_path LIMIT 1`,
    );
  const sameName = after("w.project_name = ? AND w.root_path > ?");
  const nextName = after("w.project_name > ?");
  const contexts: PathContext[] = [];
  let last: PathContext | undefined = { name: "", rootPath: "" };
  while (
    (last = (sameName.get(project, last.name, last.rootPath) ?? nextName.get(project, last.name)) as
      PathContext | undefined)
  )
    contexts.push(last);
  return contexts;
}

/** The Knowledge of a project that match one of `paths` (path keys), through the pattern keys: O(candidates x paths). */
function matching(db: DatabaseSync, project: number, paths: readonly string[]): Array<Subject & { held: Held }> {
  const contexts = contextsOf(db, project);
  if (contexts.length === 0) return [];
  const keys = new Set(
    contexts.flatMap((context) =>
      appliesToLookupKeys(
        paths.map((path) => comparable(path, context)),
        [context],
      ),
    ),
  );
  const rows = db
    .prepare(
      `SELECT ${HELD_ROW_SQL}
       FROM (SELECT DISTINCT a.knowledge_id AS id
             FROM json_each(?) AS wanted CROSS JOIN ${throughIndex("idx_knowledge_applies_key", "a")}
               ON a.key_hash = wanted.value AND a.status IN (${KNOWLEDGE_STATUSES.map(() => "?").join(", ")})
                 AND a.project = ?) AS candidate
       CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_waiting_1", "w")} ON w.knowledge_id = candidate.id`,
    )
    .all(JSON.stringify([...keys]), ...KNOWLEDGE_STATUSES, project) as unknown as HeldRow[];
  return rows.flatMap((row) => {
    const subject = toSubject(row);
    if (!paths.some((path) => subject.matches(comparable(path, subject.context)))) return [];
    return [{ ...subject, held: heldOf(row) }];
  });
}

/** Writes what each Knowledge holds, those that hold it already left alone: one statement, whatever their number. */
function store(db: DatabaseSync, held: ReadonlyMap<number, Held>): void {
  if (held.size === 0) return;
  const rows = [...held].map(([seq, { latest, previous }]) => [
    seq,
    ...[latest, previous].flatMap((change) => [change?.at ?? null, change?.seq ?? null]),
  ]);
  const valueOf = (index: number) => `json_extract(held.value, '$[${index + 1}]')`;
  db.prepare(
    `UPDATE knowledge_waiting AS w SET ${LATEST_COLUMNS.map((column, index) => `${column} = ${valueOf(index)}`).join(", ")}
     FROM json_each(?) AS held WHERE w.walk_seq = json_extract(held.value, '$[0]')
       AND (${LATEST_COLUMNS.map((column, index) => `w.${column} IS NOT ${valueOf(index)}`).join(" OR ")})`,
  ).run(JSON.stringify(rows));
}

/**
 * The subjects a path (in the form of `comparable`) may match, by the segments its patterns are found by. Patterns and
 * paths are both of that form, so no context is left to cut and equal segments are equal text.
 */
export function subjectIndex(subjects: readonly Subject[]): (path: string) => Iterable<Subject> {
  const anchors = new Map<string, Set<Subject>>();
  const insides = new Map<string, Set<Subject>>();
  const hold = (index: Map<string, Set<Subject>>, segment: string, subject: Subject): void => {
    const held = index.get(segment);
    if (held) held.add(subject);
    else index.set(segment, new Set([subject]));
  };
  for (const subject of subjects) {
    for (const pattern of subject.patterns) {
      const { anchor, inside } = appliesToEntrySegments(pattern) ?? { inside: [] };
      if (anchor !== undefined) hold(anchors, anchor, subject);
      for (const segment of inside) hold(insides, segment, subject);
    }
  }
  return (path) => {
    const segments = segmentsOf(path);
    const found = new Set(anchors.get(""));
    for (const segment of segments) for (const subject of anchors.get(segment) ?? []) found.add(subject);
    for (const subject of insides.get(segments.at(-1) ?? "") ?? []) found.add(subject);
    return found;
  };
}

/**
 * The paths of a project that a subject matches, the newest change first (`path_stats.last_changed_at` bounds every
 * change of a path), each with the subjects that still need a path of that bound; it ends when none does. A subject that
 * needs one no more never does again. The subjects are of one project and one context. O(the paths passed + the
 * matches), at worst every distinct path, whatever the number of subjects.
 */
export function* matchedPaths(
  db: DatabaseSync,
  subjects: readonly Subject[],
  needs: (subject: Subject, bound: number) => boolean,
): Generator<{ readonly key: string; readonly path: string; readonly matched: readonly Subject[] }> {
  const { project, context } = subjects[0]!;
  const paths = db
    .prepare(
      `SELECT p.path_key, p.last_changed_at FROM ${throughIndex("idx_path_stats_newest", "p")}
       WHERE p.project = ? ORDER BY p.last_changed_at DESC`,
    )
    .iterate(project) as Iterable<{ path_key: string; last_changed_at: number }>;
  // Keyed at the first path: a project without any costs its long patterns nothing.
  let candidatesOf: ReturnType<typeof subjectIndex> | undefined;
  const open = new Set(subjects);
  for (const { path_key: key, last_changed_at: bound } of paths) {
    for (const subject of open) {
      if (needs(subject, bound)) break;
      open.delete(subject);
    }
    if (open.size === 0) return;
    const path = comparable(key, context);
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
 * What every subject of one project and one context holds, in one walk of the project's paths, the newest first: it ends
 * at the first path older than what each of them still needs (the stopping rule of Fagin's threshold algorithm, with
 * one sorted list). What a subject needs only rises, so one passed is never looked at again.
 */
function findLatest(db: DatabaseSync, hash: PathHash, subjects: readonly Subject[]): Map<Subject, Held> {
  const { project } = subjects[0]!;
  const projectId = projectIdOf(db, project);
  const newestOf = db.prepare(
    `SELECT sp.completed_at AS at, sp.session_walk_seq AS seq FROM ${throughIndex("idx_session_paths_key", "sp")}
     WHERE sp.key_hash = ? AND sp.counted = 1 AND sp.project = ? AND sp.path_key = ? ${NEWEST_FIRST_SQL} LIMIT ?`,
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

/** The id of a project the path tables name by number: its paths are hashed with it. */
export function projectIdOf(db: DatabaseSync, project: number): string {
  const row = db
    .prepare(`SELECT p.id FROM ${throughIndex("ux_projects_walk_seq", "p")} WHERE p.walk_seq = ?`)
    .get(project) as { id: string };
  return row.id;
}

/** The subjects one walk of `matchedPaths` can serve together. */
export function walkGroups(subjects: readonly Subject[]): Subject[][] {
  const groups = new Map<string, Subject[]>();
  for (const subject of subjects) {
    const key = JSON.stringify([subject.project, subject.context]);
    const group = groups.get(key);
    if (group) group.push(subject);
    else groups.set(key, [subject]);
  }
  return [...groups.values()];
}

/** What each of these Knowledge holds, from the rows of `session_paths` alone: one walk for all of a project. */
export function findAgain(db: DatabaseSync, hash: PathHash, seqs: Iterable<number>): void {
  const rows = db
    .prepare(
      `SELECT ${PATTERN_ROW_SQL} FROM json_each(?) AS ids
       CROSS JOIN ${byRowid("knowledge_waiting", "w")} ON w.walk_seq = ids.value`,
    )
    .all(idListJson(seqs)) as unknown as PatternRow[];
  const subjects = rows.map(toSubject);
  const held = new Map<number, Held>(subjects.map(({ seq }) => [seq, {}]));
  for (const group of walkGroups(subjects.filter(({ patterns }) => patterns.length > 0)))
    for (const [{ seq }, found] of findLatest(db, hash, group)) held.set(seq, found);
  store(db, held);
}

/**
 * After the derived columns of a Knowledge changed: those to find again. What it is compared by makes its changes other
 * ones, and an earlier baseline can bring back one that was not kept; a later one only drops those up to it.
 */
export function afterWaitingRow(
  db: DatabaseSync,
  removed: readonly ProjectionRow[],
  added: readonly ProjectionRow[],
): number[] {
  const before = new Map(removed.map((row) => [row.walk_seq, row]));
  const rows = added as unknown as Array<ProjectionRow & PatternRow>;
  for (const slot of ["latest", "previous"]) {
    const drop = db.prepare(
      `UPDATE knowledge_waiting SET ${slot}_at = NULL, ${slot}_walk_seq = NULL
       WHERE walk_seq = ? AND ${slot}_at <= baseline_at`,
    );
    for (const row of rows) drop.run(row.walk_seq);
  }
  const again = rows.filter((row) => {
    const old = before.get(row.walk_seq);
    if (!old || COMPARED_COLUMNS.some((column) => old[column] !== row[column])) return true;
    return row.baseline_at < (old.baseline_at as number);
  });
  return again.map((row) => row.walk_seq);
}

/**
 * After the `session_paths` rows of one Session changed: the Knowledge to find again. Every one the arrived rows match
 * takes this Session in at its place; of those that had it, the ones it no longer holds at the same place are returned.
 * All rows of a Session share its place in the order.
 */
export function afterSessionPaths(db: DatabaseSync, removed: readonly PathRow[], added: readonly PathRow[]): number[] {
  const arrived = added.filter(({ counted }) => counted);
  const first = arrived[0];
  if (first) {
    const change = { at: first.completed_at, seq: ofPathRowId(first.id).walkSeq };
    const paths = arrived.map((row) => row.path_key);
    const placed = new Map<number, Held>();
    for (const subject of matching(db, first.project, paths)) {
      const { seq, ownSeq, held, baseline } = subject;
      const before = [held.latest, held.previous].find((each) => each?.seq === change.seq);
      // Gone back in time, another Session may be before it: `lostBy` finds the old place gone.
      if (ownSeq === change.seq || (before && isNewer(before, change))) continue;
      placed.set(seq, withChange(held, change, baseline));
    }
    store(db, placed);
  }
  const left = removed.find(({ counted }) => counted);
  return left ? lostBy(db, ofPathRowId(left.id).walkSeq) : [];
}

/** The Knowledge that hold the Session, but whose patterns match none of its present rows at that place. */
function lostBy(db: DatabaseSync, session: number): number[] {
  const holding = (column: string, index: Parameters<typeof throughIndex>[0]) =>
    db
      .prepare(`SELECT ${HELD_ROW_SQL} FROM ${throughIndex(index, "w")} WHERE w.${column} = ?`)
      .all(session) as unknown as HeldRow[];
  const holders = [
    ...holding("latest_walk_seq", "idx_knowledge_waiting_latest_session"),
    ...holding("previous_walk_seq", "idx_knowledge_waiting_previous_session"),
  ];
  if (holders.length === 0) return [];
  const rows = db
    .prepare(
      `SELECT sp.project, sp.path_key, sp.completed_at AS at
       FROM ${byRowid("session_paths", "sp")} WHERE ${pathsOfSession("?1")} AND sp.counted = 1`,
    )
    .all(session) as Array<{ project: number; path_key: string; at: number }>;
  return holders.flatMap((holder) => {
    const subject = toSubject(holder);
    const { latest, previous } = heldOf(holder);
    const { at } = (latest?.seq === session ? latest : previous)!;
    const holds = rows.some(
      (row) =>
        row.project === subject.project && row.at === at && subject.matches(comparable(row.path_key, subject.context)),
    );
    return holds ? [] : [subject.seq];
  });
}
