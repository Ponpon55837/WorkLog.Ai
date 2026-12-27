/*
 * What later Sessions say against Knowledge (#659), read from the rows of `projector/knowledge-waiting.ts`: a list reads
 * the flag and the newest change, one record on its own also how many Sessions there are and what they changed. Both
 * compare only with the patterns, name and root stored in that row. Without a projection that is up to date nothing is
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
import { throughIndex } from "./database-schema.js";
import { appliesToBreadthOf, breadthWindowOf, isBroadAppliesTo, touchedInWindow } from "./knowledge-breadth.js";
import { directFlags, knowledgeTextRows, mentionSetOf, type KnowledgeTextRow } from "./knowledge-mentions.js";
import { COUNTED_PATH_SQL, OVER_COUNTED_LIMIT_SQL } from "./projector/counted-paths.js";
import {
  comparable,
  matchedPaths,
  PATTERN_ROW_SQL,
  toSubject,
  walkGroups,
  type PatternRow,
  type Subject,
} from "./projector/knowledge-waiting.js";
import type { ProjectsAsked } from "./projector/projector.js";
import { catchUpForRead, projectionReadState } from "./projector/read-gate.js";
import { pathHash, SESSION_PATHS } from "./projector/session-paths.js";
import { idListJson, perTrackedProject } from "./query/single-candidate.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { compareSqlText } from "./sql-text-order.js";

const SHOWN_PATHS = 5;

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

/** A later Session that changed what a Knowledge covers. */
export interface LaterChange {
  readonly id: string;
  readonly completedAt: string;
  /** The paths of it that match, as they are compared, in byte order. */
  readonly paths: readonly string[];
}

/** The later Sessions of one Knowledge with what a reader is shown of them. */
export interface ShownChanges {
  /** Every one, the newest first. */
  readonly changes: readonly LaterChange[];
  /** How many of them changed a path the Knowledge names; absent when there was too much text to compare. */
  readonly direct?: number;
  readonly newest: readonly AgentReviewLaterSession[];
}

interface LaterRow {
  readonly id: string;
  readonly at: number;
  readonly seq: number;
  readonly exact: string;
}

interface SessionChange {
  readonly id: string;
  readonly at: number;
  readonly seq: number;
  readonly shown: string[];
  readonly paths: string[];
}

/** `StalenessState.told` of an answer that is `pending`. */
export function flagsTold({ reason }: PendingCompleteness): boolean {
  return reason === "skipped";
}

/** For a caller that reads the flags inside its own transaction, where nothing can be brought up to date: before it. */
export function catchUpStaleness(db: DatabaseSync, readOnly = false): void {
  catchUpForRead(db, [SESSION_PATHS], { readOnly });
}

/** `read` runs in the snapshot the state describes, after one bounded try to catch up. */
export function readStaleness<T>(
  db: DatabaseSync,
  projects: ProjectsAsked,
  readOnly: boolean,
  read: (state: StalenessState) => T,
): T {
  catchUpStaleness(db, readOnly);
  return readStalenessAsKept(db, projects, read);
}

/** For a caller that has tried `catchUpStaleness` itself. */
export function readStalenessAsKept<T>(
  db: DatabaseSync,
  projects: ProjectsAsked,
  read: (state: StalenessState) => T,
): T {
  return runReadTransaction(db, () => {
    const { completeness } = projectionReadState(db, [SESSION_PATHS], projects);
    if (completeness.state !== "pending") return read({ told: true });
    return read({ pending: completeness, told: flagsTold(completeness) });
  });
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
       CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_waiting_1", "w")} ON w.knowledge_id = ids.value
       WHERE ${STALE_SQL}`,
    )
    .all(idListJson(ids)) as unknown as PatternRow[];
  return rows.map(toSubject);
}

/** The paths of a Session that count, each as it is shown and as `subject` compares it, in byte order. */
function countedPaths(db: DatabaseSync, sessionId: string): Array<{ exact: string; key: string }> {
  return db
    .prepare(
      `SELECT s.path_exact AS exact, s.path_key AS key FROM ${throughIndex("sqlite_autoindex_session_paths_1", "s")}
       WHERE s.session_id = ? AND ${COUNTED_PATH_SQL("s")} ORDER BY s.path_exact`,
    )
    .all(sessionId) as Array<{ exact: string; key: string }>;
}

/** The reason and breadth of each stale Knowledge: labels only, without a breadth when it was too much to compare. */
function breadthLabels(
  db: DatabaseSync,
  subjects: readonly Subject[],
): Map<string, Pick<KnowledgeStaleness, "reason" | "appliesToBreadth">> {
  const labels = new Map<string, Pick<KnowledgeStaleness, "reason" | "appliesToBreadth">>();
  for (const group of walkGroups(subjects)) {
    const window = breadthWindowOf(db, group[0]!.projectId, createAppliesToBudget());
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
export function newestChanges(db: DatabaseSync, ids: readonly string[]): Map<string, KnowledgeStaleness> {
  const rows = db
    .prepare(
      `SELECT ${PATTERN_ROW_SQL}, w.latest_at, s.id AS session_id, s.title FROM json_each(?) AS ids
       CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_waiting_1", "w")} ON w.knowledge_id = ids.value
       CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = w.latest_session_id
       WHERE ${STALE_SQL}`,
    )
    .all(idListJson(ids)) as unknown as Array<PatternRow & { latest_at: number; session_id: string; title: string }>;
  const subjects = rows.map(toSubject);
  const labels = breadthLabels(db, subjects);
  const pathsOf = new Map<string, ReturnType<typeof countedPaths>>();
  return new Map(
    rows.map((row, index) => {
      const subject = subjects[index]!;
      if (!pathsOf.has(row.session_id)) pathsOf.set(row.session_id, countedPaths(db, row.session_id));
      const paths = pathsOf
        .get(row.session_id)!
        .filter(({ key }) => subject.matches(comparable(key, subject.context)))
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

/** Per subject of one group, each later Session with the paths of it that match. One walk serves the group. */
function changesOf(db: DatabaseSync, group: readonly Subject[]): Map<Subject, Map<string, SessionChange>> {
  const { projectId } = group[0]!;
  const since = group.reduce((least, { baseline }) => Math.min(least, baseline), Infinity);
  const laterOf = db.prepare(
    `SELECT s.session_id AS id, s.completed_at AS at, s.session_walk_seq AS seq, s.path_exact AS exact
     FROM ${throughIndex("idx_session_paths_narrow", "s")}
     WHERE s.key_hash = ? AND ${COUNTED_PATH_SQL("s")} AND s.project_id = ? AND s.path_key = ? AND s.completed_at > ?`,
  );
  const found = new Map(group.map((subject) => [subject, new Map<string, SessionChange>()]));
  for (const { key, path, matched } of matchedPaths(db, group, ({ baseline }, bound) => bound > baseline)) {
    for (const row of laterOf.all(pathHash(projectId, key), projectId, key, since) as unknown as LaterRow[]) {
      for (const subject of matched) {
        if (row.at <= subject.baseline || row.id === subject.ownSessionId) continue;
        const sessions = found.get(subject)!;
        const change = sessions.get(row.id);
        if (!change) sessions.set(row.id, { ...row, shown: [row.exact], paths: [path] });
        else {
          change.shown.push(row.exact);
          change.paths.push(path);
        }
      }
    }
  }
  return found;
}

/** Those of `paths` that the Knowledge names; undefined when there was too much text to compare. */
function directPathsOf(
  { patterns, context }: Subject,
  text: KnowledgeTextRow,
  paths: readonly string[],
): ReadonlySet<string> | undefined {
  const budget = createAppliesToBudget();
  const plain = patterns.filter((pattern) => !isAppliesToGlob(pattern));
  const mentions = mentionSetOf(text, plain, [context], budget);
  const flags = mentions && directFlags(mentions, paths, true, budget);
  return flags && new Set(paths.filter((_, index) => flags[index]));
}

/** The later Sessions that changed a path the Knowledge names; undefined when there was too much text to compare. */
function directSessions(
  subject: Subject,
  text: KnowledgeTextRow,
  changes: readonly SessionChange[],
): Set<string> | undefined {
  const direct = directPathsOf(subject, text, [...new Set(changes.flatMap((change) => change.paths))]);
  return (
    direct && new Set(changes.filter((change) => change.paths.some((path) => direct.has(path))).map(({ id }) => id))
  );
}

/** Per stale record of `ids`, its later Sessions, the newest first. */
function changesFound(db: DatabaseSync, subjects: readonly Subject[]): Array<readonly [Subject, SessionChange[]]> {
  return walkGroups(subjects)
    .flatMap((group) => [...changesOf(db, group)])
    .map(([subject, found]) => [subject, [...found.values()].sort((a, b) => b.at - a.at || b.seq - a.seq)]);
}

function toLaterChange({ id, at, paths }: SessionChange): LaterChange {
  return { id, completedAt: new Date(at).toISOString(), paths: [...new Set(paths)].sort(compareSqlText) };
}

/**
 * The later Sessions of those of `ids` that are stale, the newest first, no text read. The cost follows the project's
 * paths changed since the earliest baseline and the matches, so it is for records opened by themselves or a few at a time.
 */
export function laterChanges(db: DatabaseSync, ids: readonly string[]): Map<string, readonly LaterChange[]> {
  return new Map(changesFound(db, subjectsOf(db, ids)).map(([{ id }, changes]) => [id, changes.map(toLaterChange)]));
}

/** The same with how direct they are and `shown` of each in full. */
export function shownChanges(db: DatabaseSync, ids: readonly string[], shown: number): Map<string, ShownChanges> {
  const subjects = subjectsOf(db, ids);
  const texts = new Map<string, KnowledgeTextRow>();
  for (const row of knowledgeTextRows(
    db,
    subjects.map(({ id }) => id),
  ))
    texts.set(row.id, row);
  const titleOf = db.prepare(`SELECT s.title FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ?`);
  const result = new Map<string, ShownChanges>();
  for (const [subject, changes] of changesFound(db, subjects)) {
    const direct = directSessions(subject, texts.get(subject.id)!, changes);
    result.set(subject.id, {
      changes: changes.map(toLaterChange),
      ...(direct ? { direct: direct.size } : {}),
      newest: changes.slice(0, shown).map((change) => ({
        id: change.id,
        title: (titleOf.get(change.id) as { title: string }).title,
        completedAt: new Date(change.at).toISOString(),
        paths: change.shown.sort(compareSqlText).slice(0, SHOWN_PATHS),
        ...(direct ? { scope: direct.has(change.id) ? ("direct" as const) : ("area" as const) } : {}),
      })),
    });
  }
  return result;
}

/**
 * The live Sessions after the baseline that list too many files to count and changed what the Knowledge covers. They
 * flag nothing. The cost follows the project's Sessions since the baseline, so it is for a record opened by itself.
 */
export function broadChangesSince(db: DatabaseSync, id: string): number {
  const row = db
    .prepare(
      `SELECT ${PATTERN_ROW_SQL} FROM ${throughIndex("sqlite_autoindex_knowledge_waiting_1", "w")}
       WHERE w.knowledge_id = ?`,
    )
    .get(id) as PatternRow | undefined;
  if (!row) return 0;
  const subject = toSubject(row);
  if (subject.patterns.length === 0) return 0;
  const rows = db
    .prepare(
      `SELECT s.id, p.path_key AS key
       FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
       CROSS JOIN ${throughIndex("sqlite_autoindex_session_paths_1", "p")} ON p.session_id = s.id
       WHERE s.project_id = ? AND s.voided_at IS NULL AND s.completed_at > ? AND s.id IS NOT ?
         AND ${OVER_COUNTED_LIMIT_SQL("s.id")} AND p.role = 'changed' AND p.key_head = 1`,
    )
    .iterate(subject.projectId, new Date(subject.baseline).toISOString(), subject.ownSessionId) as Iterable<{
    id: string;
    key: string;
  }>;
  const touching = new Set<string>();
  for (const { id: sessionId, key } of rows) {
    if (!touching.has(sessionId) && subject.matches(comparable(key, subject.context))) touching.add(sessionId);
  }
  return touching.size;
}
