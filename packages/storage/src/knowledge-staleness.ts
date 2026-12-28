/*
 * What later Sessions say against Knowledge (#659), read from the rows of `projector/knowledge-waiting.ts`: a list reads
 * the flag and the newest change, one record on its own also how many Sessions there are and what they changed. Both
 * compare only with the patterns stored in that row. Without a projection that is up to date nothing is
 * flagged: `StalenessState` says so, and no reader tells the absence of a flag as "not stale".
 */
import type { DatabaseSync } from "node:sqlite";
import {
  isAppliesToGlob,
  type AgentReviewLaterSession,
  type KnowledgeStaleness,
  type PendingCompleteness,
} from "@work-intelligence/core";
import { createAppliesToBudget, hasAppliesToSql } from "./applies-to-match.js";
import { byRowid, throughIndex } from "./database-schema.js";
import {
  appliesToBreadthOf,
  breadthWindowOf,
  isBroadAppliesTo,
  touchedInWindow,
  type BreadthWindow,
} from "./knowledge-breadth.js";
import { directFlags, knowledgeTextRows, mentionSetOf, type KnowledgeTextRow } from "./knowledge-mentions.js";
import {
  matchedPaths,
  mayMatchSql,
  PATTERN_ROW_SQL,
  PROJECT_OF_ROW,
  toSubject,
  walkGroups,
  type PatternRow,
  type Subject,
} from "./projector/knowledge-waiting.js";
import type { ProjectsAsked } from "./projector/projector.js";
import { catchUpForRead, projectionReadState } from "./projector/read-gate.js";
import { pathHash, SESSION_PATHS } from "./projector/session-paths.js";
import { byIdList, idListJson, perTrackedProject } from "./query/single-candidate.js";
import type { GaveUp } from "./read-upkeep.js";
import { pathsOfSession } from "./session-path-rows.js";
import type { ReadScope } from "./read-scope.js";
import { normalizePath } from "./search-text.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { compareSqlText } from "./sql-text-order.js";

const SHOWN_PATHS = 5;

/** The matching paths whose Sessions one statement reads: what is held at a time, whatever the history. */
const PATHS_PER_READ = 500;

const WINDOWS = Symbol("the breadth window of each project");

/** The longest `pending` a reader of the flags can answer, for an answer that reserves its room. */
export const WIDEST_LATER_CHANGE_PENDING = {
  projection: SESSION_PATHS.name,
  reason: "newer_version",
} as const satisfies Pick<PendingCompleteness, "projection" | "reason">;

/** A Knowledge row whose newest change is later than its baseline, for a FROM with the row as `w`. */
export const STALE_SQL = "w.latest_at > w.baseline_at";

export interface StalenessState {
  /** Why the flags are not all there is to tell; absent when they are. */
  readonly pending?: PendingCompleteness;
  /**
   * Whether the flags may be told. A Session or Knowledge that was passed over (`skipped`) can hide a flag but never
   * makes one, so those there are stand; behind or rebuilding, a flag may be one that no longer holds.
   */
  readonly told: boolean;
}

/** See `stalenessOnce`. */
export type StalenessOnce = () => StalenessState;

/** A later Session that changed what a Knowledge covers. */
export interface LaterChange {
  readonly id: string;
  readonly completedAt: string;
  /** The paths of it that match, as they are compared, in byte order. */
  readonly paths: readonly string[];
}

/** Which later Sessions there are, each told once however many Knowledge it is later work for. */
export interface LaterSessions {
  /** By `walk_seq`. */
  readonly sessions: ReadonlyMap<number, Pick<LaterChange, "id" | "completedAt">>;
  /** Of each Knowledge, the `walk_seq` of its own. */
  readonly of: ReadonlyMap<string, ReadonlySet<number>>;
}

/** The later Sessions of one Knowledge with what a reader is shown of them. */
export interface ShownChanges {
  /** Every one, the newest first. */
  readonly changes: readonly LaterChange[];
  /** How many of them changed a path the Knowledge names; absent when there was too much text to compare. */
  readonly direct?: number;
  readonly newest: readonly AgentReviewLaterSession[];
}

/** The later Sessions of one Knowledge by number alone. */
export interface LaterCount {
  readonly sessions: number;
  /** How many of them changed a path the Knowledge names; absent when there was too much text to compare. */
  readonly direct?: number;
}

/** A path of the project that the Knowledge covers and a later Session changed. */
interface ChangedPath {
  readonly hash: number;
  readonly key: string;
  /** As the patterns are compared with it. */
  readonly path: string;
  /** Another path has rows under the same hash, so the rows of this one are told by their text. */
  readonly shared: boolean;
}

/** What the rows under the hash of a path say: 0 or 1 each. */
interface ChangedFact {
  readonly asked: number;
  readonly shared: number;
  /** One of them is of a later Session, whatever the path. */
  readonly later: number;
}

interface LaterRow {
  /** Which of the paths asked for it changed. */
  readonly asked: number;
  readonly at: number;
  readonly seq: number;
  readonly exact: string;
}

/** One path of one Session. */
interface LaterPath extends Omit<LaterRow, "asked"> {
  /** As the patterns are compared with it. */
  readonly path: string;
  /** Those that match it and are older than the Session. */
  readonly subjects: readonly Subject[];
}

/** The changes of one later Session, by its `walk_seq`. */
interface SessionChange {
  readonly at: number;
  readonly seq: number;
  readonly shown: string[];
  readonly paths: string[];
}

interface NamedChange extends SessionChange {
  readonly id: string;
  readonly title: string;
}

/** `StalenessState.told` of an answer that is `pending`. */
export function flagsTold({ reason }: PendingCompleteness): boolean {
  return reason === "skipped";
}

/** One bounded try to catch up, for the entry of a read: before the transaction that tells what later work changed. */
export function catchUpStaleness(db: DatabaseSync, readOnly = false): GaveUp {
  return catchUpForRead(db, [{ projection: SESSION_PATHS }], { readOnly });
}

/** `read` runs in the snapshot the state describes. The caller has called `catchUpStaleness` before its transaction. */
export function readStaleness<T>(db: DatabaseSync, projects: ProjectsAsked, read: (state: StalenessState) => T): T {
  return runReadTransaction(db, () => {
    const { completeness } = projectionReadState(db, [{ projection: SESSION_PATHS }], projects);
    if (completeness.state !== "pending") return read({ told: true });
    return read({ pending: completeness, told: flagsTold(completeness) });
  });
}

/** The state for several reads in the caller's one snapshot: read by the first of them that asks, if one does. */
export function stalenessOnce(db: DatabaseSync, projects: ProjectsAsked): StalenessOnce {
  let state: StalenessState | undefined;
  return () => (state ??= readStaleness(db, projects, (found) => found));
}

/** Whether later work can put any active Knowledge in doubt, of one tracked project or of every one. */
export function hasKnowledgeWithAppliesTo(db: DatabaseSync, projectId?: string): boolean {
  const any = db
    .prepare(
      `SELECT 1 FROM ${perTrackedProject("idx_knowledge_project_status_updated_walk", "k", projectId !== undefined)}
         AND k.status = 'active' AND ${hasAppliesToSql("k.applies_to_json")} LIMIT 1`,
    )
    .get(...(projectId === undefined ? [] : [projectId]));
  return any !== undefined;
}

function subjectsOf(db: DatabaseSync, ids: readonly string[]): Subject[] {
  const rows = db
    .prepare(
      `SELECT ${PATTERN_ROW_SQL} FROM json_each(?) AS ids
       CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_waiting_1", "w")} ON w.knowledge_id = ids.value ${PROJECT_OF_ROW}
       WHERE ${STALE_SQL}`,
    )
    .all(idListJson(ids)) as unknown as PatternRow[];
  return rows.map(toSubject);
}

/** The paths of each Session, by its `walk_seq`, that count: each as shown and as its key, in byte order. */
function countedPaths(
  db: DatabaseSync,
  sessions: ReadonlySet<number>,
): Map<number, Array<{ exact: string; key: string }>> {
  const rows = db
    .prepare(
      `SELECT ids.value AS session, sp.path_exact AS exact, sp.path_key AS key FROM json_each(?) AS ids
       CROSS JOIN ${byRowid("session_paths", "sp")} ON ${pathsOfSession("ids.value")}
       WHERE sp.counted = 1 ORDER BY sp.path_exact`,
    )
    .all(idListJson(sessions)) as Array<{ session: number; exact: string; key: string }>;
  const paths = new Map<number, Array<{ exact: string; key: string }>>([...sessions].map((session) => [session, []]));
  for (const { session, ...path } of rows) paths.get(session)!.push(path);
  return paths;
}

/** The window of the project of `subject`, one for all the reads of a `scope`: also that there is none to compare. */
function breadthWindowIn(
  scope: ReadScope | undefined,
  db: DatabaseSync,
  { projectId, context }: Subject,
): BreadthWindow | undefined {
  const shared = scope?.mapOf<{ window: BreadthWindow | undefined }>(WINDOWS);
  const key = JSON.stringify([projectId, context.name, context.rootPath]);
  const held = shared?.get(key);
  if (held) return held.window;
  const window = breadthWindowOf(db, projectId, context, createAppliesToBudget());
  shared?.set(key, { window });
  return window;
}

/** The reason and breadth of each stale Knowledge: labels only, without a breadth when it was too much to compare. */
function breadthLabels(
  db: DatabaseSync,
  subjects: readonly Subject[],
  scope: ReadScope | undefined,
): Map<string, Pick<KnowledgeStaleness, "reason" | "appliesToBreadth">> {
  const labels = new Map<string, Pick<KnowledgeStaleness, "reason" | "appliesToBreadth">>();
  for (const group of walkGroups(subjects)) {
    const window = breadthWindowIn(scope, db, group[0]!);
    const touched = window && touchedInWindow(window, group, createAppliesToBudget());
    for (const { id } of group) {
      const count = touched?.get(id) ?? 0;
      const appliesToBreadth = touched && appliesToBreadthOf(count, window.sessions);
      const broad = appliesToBreadth !== undefined && isBroadAppliesTo(count, window!.sessions);
      labels.set(id, {
        reason: broad ? "broad_applies_to" : "applies_to_changed",
        ...(appliesToBreadth ? { appliesToBreadth } : {}),
      });
    }
  }
  return labels;
}

/** Those of `ids` that later work put in doubt, each with the newest change of what it covers. */
export function newestChanges(
  db: DatabaseSync,
  ids: readonly string[],
  scope?: ReadScope,
): Map<string, KnowledgeStaleness> {
  const rows = db
    .prepare(
      `SELECT ${PATTERN_ROW_SQL}, w.latest_at, w.latest_walk_seq, s.id AS session_id, s.title FROM json_each(?) AS ids
       CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_waiting_1", "w")} ON w.knowledge_id = ids.value ${PROJECT_OF_ROW}
       CROSS JOIN ${throughIndex("ux_sessions_walk_seq", "s")} ON s.walk_seq = w.latest_walk_seq
       WHERE ${STALE_SQL}`,
    )
    .all(idListJson(ids)) as unknown as Array<
    PatternRow & { latest_at: number; latest_walk_seq: number; session_id: string; title: string }
  >;
  const subjects = rows.map(toSubject);
  const labels = breadthLabels(db, subjects, scope);
  const pathsOf = countedPaths(db, new Set(rows.map((row) => row.latest_walk_seq)));
  return new Map(
    rows.map((row, index) => {
      const subject = subjects[index]!;
      const paths = pathsOf
        .get(row.latest_walk_seq)!
        .filter(({ key }) => subject.matches(normalizePath(key, [subject.context])))
        .map(({ exact }) => exact);
      return [
        subject.id,
        {
          sessionId: row.session_id,
          sessionTitle: row.title,
          completedAt: new Date(row.latest_at).toISOString(),
          paths: paths.slice(0, SHOWN_PATHS),
          ...labels.get(subject.id)!,
        },
      ];
    }),
  );
}

function* inBatches<T>(items: Iterable<T>, size: number): Generator<T[]> {
  let batch: T[] = [];
  for (const item of items) {
    batch.push(item);
    if (batch.length < size) continue;
    yield batch;
    batch = [];
  }
  if (batch.length > 0) yield batch;
}

/**
 * Of one group, each path a Session changed with the subjects it is later work for, a path of a Session once. One walk
 * serves the group, and one statement each `PATHS_PER_READ` of the paths that match.
 */
function* laterPaths(db: DatabaseSync, group: readonly Subject[]): Generator<LaterPath, void, undefined> {
  const { project, projectId } = group[0]!;
  const since = group.reduce((least, { baseline }) => Math.min(least, baseline), Infinity);
  const laterOf = db.prepare(
    `SELECT asked.key AS asked, sp.completed_at AS at, sp.session_walk_seq AS seq, sp.path_exact AS exact
     FROM json_each(?) AS asked CROSS JOIN ${throughIndex("idx_session_paths_key", "sp")}
       ON sp.key_hash = json_extract(asked.value, '$[0]') AND sp.counted = 1 AND sp.completed_at > ? AND sp.project = ?
         AND sp.path_key = json_extract(asked.value, '$[1]')`,
  );
  const matching = matchedPaths(db, group, ({ baseline }, bound) => bound > baseline, since);
  for (const batch of inBatches(matching, PATHS_PER_READ)) {
    const keys = JSON.stringify(batch.map(({ key }) => [pathHash(projectId, key), key]));
    for (const { asked, at, seq, exact } of laterOf.iterate(keys, since, project) as unknown as Iterable<LaterRow>) {
      const { path, matched } = batch[asked]!;
      const subjects = matched.filter(({ baseline, ownSeq }) => at > baseline && seq !== ownSeq);
      yield { at, seq, exact, path, subjects };
    }
  }
}

/** Per subject of one group, each later Session with the paths of it that match. */
function changesOf(db: DatabaseSync, group: readonly Subject[]): Map<Subject, Map<number, SessionChange>> {
  const found = new Map(group.map((subject) => [subject, new Map<number, SessionChange>()]));
  for (const { at, seq, exact, path, subjects } of laterPaths(db, group)) {
    for (const subject of subjects) {
      const sessions = found.get(subject)!;
      const change = sessions.get(seq);
      if (!change) sessions.set(seq, { at, seq, shown: [exact], paths: [path] });
      else {
        change.shown.push(exact);
        change.paths.push(path);
      }
    }
  }
  return found;
}

/** Those of `changed`, paths as the patterns are compared with, that the Knowledge names; undefined for too much text. */
function directPaths(
  { patterns, context }: Subject,
  text: KnowledgeTextRow,
  changed: Iterable<string>,
): Set<string> | undefined {
  const budget = createAppliesToBudget();
  const plain = patterns.filter((pattern) => !isAppliesToGlob(pattern));
  const mentions = mentionSetOf(text, plain, [context], budget);
  const paths = [...new Set(changed)];
  const flags = mentions && directFlags(mentions, paths, true, budget);
  return flags && new Set(paths.filter((_, index) => flags[index]));
}

/** The later Sessions that changed a path the Knowledge names; undefined when there was too much text to compare. */
function directSessions(
  subject: Subject,
  text: KnowledgeTextRow,
  changes: readonly SessionChange[],
): Set<number> | undefined {
  const direct = directPaths(
    subject,
    text,
    changes.flatMap((change) => change.paths),
  );
  return (
    direct && new Set(changes.filter((change) => change.paths.some((path) => direct.has(path))).map(({ seq }) => seq))
  );
}

/**
 * The later Sessions that changed one of `paths`, by their `walk_seq`: a union, as one Session may have changed several.
 * A path that shares its hash is read by the text of its rows, the others from the index alone.
 */
function sessionsThatChanged(
  db: DatabaseSync,
  { project, baseline, ownSeq }: Subject,
  paths: readonly ChangedPath[],
): Set<number> {
  const sessions = new Set<number>();
  for (const shared of [false, true]) {
    const statement = db.prepare(
      `SELECT DISTINCT sp.session_walk_seq AS seq
       FROM json_each(?) AS asked CROSS JOIN ${throughIndex("idx_session_paths_key", "sp")}
         ON sp.key_hash = json_extract(asked.value, '$[0]') AND sp.counted = 1 AND sp.completed_at > ?
         ${shared ? "AND sp.project = ? AND sp.path_key = json_extract(asked.value, '$[1]')" : ""}`,
    );
    const asked = paths.filter((path) => path.shared === shared);
    for (const batch of inBatches(asked, PATHS_PER_READ)) {
      const keys = JSON.stringify(batch.map(({ hash, key }) => [hash, key]));
      const rows = statement.iterate(keys, baseline, ...(shared ? [project] : [])) as Iterable<{ seq: number }>;
      for (const { seq } of rows) if (seq !== ownSeq) sessions.add(seq);
    }
  }
  return sessions;
}

/**
 * The paths the subject matches that a later Session changed, its own left out. The rows under a hash are all of one
 * path exactly when they are as many as `path_stats` counts for it, since the rows of the path are among them.
 */
function changedPaths(db: DatabaseSync, subject: Subject): ChangedPath[] {
  const { project, projectId, baseline, ownSeq } = subject;
  const rowsOf = (condition: string) =>
    `FROM ${throughIndex("idx_session_paths_key", "sp")}
     WHERE sp.key_hash = json_extract(asked.value, '$[0]') AND sp.counted = 1 ${condition}`;
  const statement = db.prepare(
    `SELECT asked.key AS asked, p.session_count <> (SELECT COUNT(*) ${rowsOf("")}) AS shared,
       EXISTS (SELECT 1 ${rowsOf("AND sp.completed_at > ? AND sp.session_walk_seq IS NOT ?")}) AS later
     FROM json_each(?) AS asked CROSS JOIN ${byRowid("path_stats", "p")}
       ON p.project = ? AND p.path_key = json_extract(asked.value, '$[1]')`,
  );
  const changed: ChangedPath[] = [];
  const matching = matchedPaths(db, [subject], (_, bound) => bound > baseline, baseline);
  for (const batch of inBatches(matching, PATHS_PER_READ)) {
    const hashed = batch.map(({ key, path }) => ({ hash: pathHash(projectId, key), key, path }));
    const keys = JSON.stringify(hashed.map(({ hash, key }) => [hash, key]));
    const facts = statement.iterate(baseline, ownSeq, keys, project) as unknown as Iterable<ChangedFact>;
    for (const { asked, shared, later } of facts) {
      const path = { ...hashed[asked]!, shared: shared === 1 };
      if (path.shared ? sessionsThatChanged(db, subject, [path]).size > 0 : later === 1) changed.push(path);
    }
  }
  return changed;
}

/** The id and title of each Session, by its `walk_seq`. */
function sessionsBySeq(db: DatabaseSync, seqs: Iterable<number>): Map<number, { id: string; title: string }> {
  const rows = db
    .prepare(`SELECT s.walk_seq, s.id, s.title FROM ${byIdList("ux_sessions_walk_seq", "s")} ON s.walk_seq = ids.value`)
    .all(idListJson(seqs)) as Array<{ walk_seq: number; id: string; title: string }>;
  return new Map(rows.map(({ walk_seq: seq, ...session }) => [seq, session]));
}

/** Per stale record of `ids`, its later Sessions, the newest first. */
function changesFound(db: DatabaseSync, subjects: readonly Subject[]): Array<readonly [Subject, NamedChange[]]> {
  const all = walkGroups(subjects).flatMap((group) => [...changesOf(db, group)]);
  const sessionOf = sessionsBySeq(db, new Set(all.flatMap(([, found]) => [...found.keys()])));
  return all.map(([subject, found]) => [
    subject,
    [...found.values()]
      .sort((a, b) => b.at - a.at || b.seq - a.seq)
      .map((change) => ({ ...change, ...sessionOf.get(change.seq)! })),
  ]);
}

function toLaterChange({ id, at, paths }: NamedChange): LaterChange {
  return { id, completedAt: new Date(at).toISOString(), paths: [...new Set(paths)].sort(compareSqlText) };
}

/**
 * The later Sessions of those of `ids` that are stale, the newest first, no text read. The cost follows the project's
 * paths changed since the earliest baseline and the matches, so it is for records opened by themselves or a few at a time.
 */
export function laterChanges(db: DatabaseSync, ids: readonly string[]): Map<string, readonly LaterChange[]> {
  return new Map(changesFound(db, subjectsOf(db, ids)).map(([{ id }, changes]) => [id, changes.map(toLaterChange)]));
}

/** As `laterChanges`, without their paths and in no order. */
export function laterSessions(db: DatabaseSync, ids: readonly string[]): LaterSessions {
  const completed = new Map<number, number>();
  const of = new Map<string, Set<number>>();
  for (const group of walkGroups(subjectsOf(db, ids))) {
    const found = new Map(group.map((subject) => [subject, new Set<number>()]));
    for (const { at, seq, subjects } of laterPaths(db, group)) {
      if (subjects.length > 0) completed.set(seq, at);
      for (const subject of subjects) found.get(subject)!.add(seq);
    }
    for (const [{ id }, seqs] of found) of.set(id, seqs);
  }
  const sessionOf = sessionsBySeq(db, completed.keys());
  const sessions = new Map(
    [...completed].map(([seq, at]) => [seq, { id: sessionOf.get(seq)!.id, completedAt: new Date(at).toISOString() }]),
  );
  return { sessions, of };
}

/** As `laterChanges`, with how direct they are and `shown` of each in full. */
export function shownChanges(db: DatabaseSync, ids: readonly string[], shown: number): Map<string, ShownChanges> {
  const subjects = subjectsOf(db, ids);
  const texts = new Map<string, KnowledgeTextRow>();
  for (const row of knowledgeTextRows(
    db,
    subjects.map(({ id }) => id),
  ))
    texts.set(row.id, row);
  const result = new Map<string, ShownChanges>();
  for (const [subject, changes] of changesFound(db, subjects)) {
    const direct = directSessions(subject, texts.get(subject.id)!, changes);
    result.set(subject.id, {
      changes: changes.map(toLaterChange),
      ...(direct ? { direct: direct.size } : {}),
      newest: changes.slice(0, shown).map((change) => ({
        id: change.id,
        title: change.title,
        completedAt: new Date(change.at).toISOString(),
        paths: change.shown.sort(compareSqlText).slice(0, SHOWN_PATHS),
        ...(direct ? { scope: direct.has(change.seq) ? ("direct" as const) : ("area" as const) } : {}),
      })),
    });
  }
  return result;
}

/**
 * How many later Sessions a stale record has, as many as `shownChanges` lists, without reading one of them. The cost
 * follows the project's paths changed since the baseline and the rows of those that match, in their index alone.
 */
export function countLaterSessions(db: DatabaseSync, id: string): LaterCount | undefined {
  const [subject] = subjectsOf(db, [id]);
  if (!subject) return undefined;
  const changed = changedPaths(db, subject);
  const sessions = sessionsThatChanged(db, subject, changed).size;
  const [text] = knowledgeTextRows(db, [id]);
  const direct = directPaths(
    subject,
    text!,
    changed.map(({ path }) => path),
  );
  if (!direct) return { sessions };
  const named = changed.filter(({ path }) => direct.has(path));
  return {
    sessions,
    direct: named.length === changed.length ? sessions : sessionsThatChanged(db, subject, named).size,
  };
}

/**
 * The live Sessions after the baseline that list too many files to count and changed what the Knowledge covers. They
 * flag nothing. The cost follows the project's Sessions since the baseline, so it is for a record opened by itself.
 */
export function broadChangesSince(db: DatabaseSync, id: string): number {
  const row = db
    .prepare(
      `SELECT ${PATTERN_ROW_SQL} FROM ${throughIndex("sqlite_autoindex_knowledge_waiting_1", "w")} ${PROJECT_OF_ROW}
       WHERE w.knowledge_id = ?`,
    )
    .get(id) as PatternRow | undefined;
  if (!row) return 0;
  const subject = toSubject(row);
  if (subject.patterns.length === 0) return 0;
  const { sql, anchors } = mayMatchSql("sp.path_key", [subject]);
  const rows = db
    .prepare(
      `SELECT sp.session_walk_seq AS session, sp.path_key AS key
       FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
       CROSS JOIN ${byRowid("session_paths", "sp")} ON ${pathsOfSession("s.walk_seq")}
       WHERE s.project_id = ? AND s.voided_at IS NULL AND s.completed_at > ? AND s.walk_seq IS NOT ?
         AND (SELECT sp.broad FROM ${byRowid("session_paths", "sp")} WHERE ${pathsOfSession("s.walk_seq")} LIMIT 1)
         AND sp.changed AND sp.key_head AND ${sql}`,
    )
    .iterate(subject.projectId, new Date(subject.baseline).toISOString(), subject.ownSeq, ...anchors) as Iterable<{
    session: number;
    key: string;
  }>;
  const touching = new Set<number>();
  for (const { session, key } of rows) {
    if (!touching.has(session) && subject.matches(normalizePath(key, [subject.context]))) touching.add(session);
  }
  return touching.size;
}
