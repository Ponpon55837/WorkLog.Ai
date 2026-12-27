import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeAppliesToBreadth, KnowledgeWriteBreadth } from "@work-intelligence/core";
import {
  chargeAppliesTo,
  chargeNormalizePath,
  chargeStoredJson,
  createAppliesToBudget,
  MAX_STORED_CHANGED_FILES_JSON_BYTES,
  type AppliesToBudget,
} from "./applies-to-match.js";
import { throughIndex } from "./database-schema.js";
import { subjectIndex, subjectOf, type Subject } from "./projector/knowledge-waiting.js";
import { CHANGED_FILES_NORMAL } from "./search-repository.js";
import { normalizePath, type PathContext } from "./search-text.js";

export interface AppliesToBreadthScan {
  breadth?: KnowledgeWriteBreadth;
  broad: boolean;
  unchecked: boolean;
}

/** @internal test-only */
export const BROAD_APPLIES_TO_SHARE = 0.15;

/** @internal test-only */
export const MIN_BREADTH_SESSIONS = 10;

/** @internal test-only */
export const BREADTH_SCAN_LIMIT = 200;

/** A stored value that is not valid JSON, not an array, or above the load bound counts as no files, so it never throws. */
const FOCUSED_SESSION_SQL = `(CASE WHEN octet_length(changed_files_json) <= ${MAX_STORED_CHANGED_FILES_JSON_BYTES}
                                   AND json_valid(changed_files_json)
                              THEN (CASE WHEN json_type(changed_files_json) = 'array'
                                         THEN json_array_length(changed_files_json) ELSE 0 END)
                              ELSE 0 END) BETWEEN 1 AND ${CHANGED_FILES_NORMAL}`;

export function appliesToBreadthOf(touching: number, sessions: number): KnowledgeAppliesToBreadth | undefined {
  if (sessions <= 0) return undefined;
  return { share: Math.round((touching / sessions) * 1000) / 1000, sessions };
}

export function isBroadAppliesTo(touching: number, sessions: number): boolean {
  return sessions >= MIN_BREADTH_SESSIONS && touching / sessions > BROAD_APPLIES_TO_SHARE;
}

/** The project's newest focused Sessions: how many, whether there are more, and which of them changed each file. */
export interface BreadthWindow {
  readonly sessions: number;
  readonly truncated: boolean;
  readonly sessionsOf: ReadonlyMap<string, readonly number[]>;
  /** A file of it in the form the project's patterns are compared with, worked out once. */
  readonly comparedAs: (file: string) => string;
}

/** `undefined` when the stored lists are too long to read within the budget. */
export function breadthWindowOf(
  db: DatabaseSync,
  projectId: string,
  context: PathContext,
  budget: AppliesToBudget,
): BreadthWindow | undefined {
  const rows = db
    .prepare(
      `SELECT changed_files_json FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
       WHERE s.project_id = ? AND s.voided_at IS NULL AND ${FOCUSED_SESSION_SQL}
       ORDER BY s.completed_at DESC, s.walk_seq DESC
       LIMIT ?`,
    )
    .all(projectId, BREADTH_SCAN_LIMIT + 1) as Array<{ changed_files_json: string }>;
  const sessionsOf = new Map<string, number[]>();
  for (const [session, row] of rows.slice(0, BREADTH_SCAN_LIMIT).entries()) {
    if (!chargeStoredJson(budget, row.changed_files_json)) return undefined;
    for (const file of JSON.parse(row.changed_files_json) as unknown[]) {
      if (typeof file !== "string") continue;
      const sessions = sessionsOf.get(file);
      if (sessions) sessions.push(session);
      else sessionsOf.set(file, [session]);
    }
  }
  return {
    sessions: Math.min(rows.length, BREADTH_SCAN_LIMIT),
    truncated: rows.length > BREADTH_SCAN_LIMIT,
    sessionsOf,
    comparedAs: comparedOnce(context),
  };
}

function comparedOnce(context: PathContext): (file: string) => string {
  const compared = new Map<string, string>();
  return (file) => {
    const held = compared.get(file);
    if (held !== undefined) return held;
    const path = normalizePath(file, [context]);
    compared.set(file, path);
    return path;
  };
}

/**
 * How many Sessions of the window changed a file each subject covers, by the subject's id; the subjects are of one
 * project and one context. `undefined` when the budget ran out. The write-time scan and the labels of a list share it.
 */
export function touchedInWindow(
  { sessionsOf, comparedAs }: BreadthWindow,
  subjects: readonly Subject[],
  budget: AppliesToBudget,
): ReadonlyMap<string, number> | undefined {
  const { context } = subjects[0]!;
  const candidatesOf = subjectIndex(subjects);
  const touched = new Map(subjects.map(({ id }) => [id, new Set<number>()]));
  for (const [file, sessions] of sessionsOf) {
    if (!chargeNormalizePath(budget, file, [context])) return undefined;
    const path = comparedAs(file);
    for (const subject of candidatesOf(path)) {
      const matches = subject.matches(path, budget);
      if (budget.exhausted || !chargeAppliesTo(budget, sessions.length)) return undefined;
      if (matches) for (const session of sessions) touched.get(subject.id)!.add(session);
    }
  }
  return new Map([...touched].map(([id, found]) => [id, found.size]));
}

export function broadAppliesToWarning(breadth: KnowledgeWriteBreadth): string {
  const percent = Math.round(breadth.share * 100);
  const scope = breadth.truncated ? `the newest ${breadth.sessions}` : `${breadth.sessions}`;
  return (
    `appliesTo touches ${percent}% of this project's recent Sessions (${scope} with 1-${CHANGED_FILES_NORMAL} ` +
    `changed files), so it will often be flagged possibly stale and offered for unrelated tasks. ` +
    `Narrow it to the specific files or subdirectories this Knowledge is about.`
  );
}

/** Run after the write commits, never inside its transaction. */
export function scanAppliesToBreadth(
  db: DatabaseSync,
  projectId: string,
  context: PathContext,
  appliesTo: readonly string[],
): AppliesToBreadthScan {
  const subject = subjectOf(context, appliesTo);
  if (subject.patterns.length === 0) return { broad: false, unchecked: false };
  const window = breadthWindowOf(db, projectId, subject.context, createAppliesToBudget());
  const touched = window && touchedInWindow(window, [subject], createAppliesToBudget());
  if (!touched) return { broad: false, unchecked: true };
  const { sessions, truncated } = window;
  const count = touched.get(subject.id)!;
  const breadth = appliesToBreadthOf(count, sessions);
  const broad = isBroadAppliesTo(count, sessions);
  return { ...(breadth ? { breadth: { ...breadth, truncated, broad } } : {}), broad, unchecked: false };
}
