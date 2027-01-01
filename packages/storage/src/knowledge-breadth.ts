import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeAppliesToBreadth, KnowledgeWriteBreadth } from "@work-intelligence/core";
import { appliesToAnchor, segmentsOf } from "./applies-to-keys.js";
import {
  APPLIES_TO_MATCH_UNIT_LIMIT,
  chargeAppliesTo,
  chargeNormalizePath,
  chargeStoredJson,
  compileAppliesTo,
  createAppliesToBudget,
  MAX_STORED_CHANGED_FILES_JSON_BYTES,
  type AppliesToBudget,
} from "./applies-to-match.js";
import { DataRevisionCache } from "./data-revision-cache.js";
import { throughIndex } from "./database-schema.js";
import { filesHolding, listedFiles, type ListedFiles } from "./listed-files.js";
import { prepared } from "./prepared-statements.js";
import { subjectOf, type Subject } from "./projector/knowledge-waiting.js";
import type { ReadScope } from "./read-scope.js";
import { CHANGED_FILES_NORMAL } from "./search-repository.js";
import { normalizePath, type PathContext } from "./search-text.js";
import { CELLS } from "./stored-cells.js";
import { readChangedFiles } from "./stored-json.js";
import { storedCaseSql } from "./stored-cell-sql.js";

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

/** With more anchors than this, one pass over the segments of every file costs less than a search for each. */
const ANCHORS_IN_TEXT = 30;

/** What one unit of the budget pays of a text search: 200 lists of 20 paths take about 0.03 ms. */
const CHARACTERS_SEARCHED_PER_UNIT = 16;

/** A list above the load bound counts as no files, so it is never loaded; one nobody can read counts as one file. */
const FILE_COUNT_SQL = `CASE WHEN octet_length(changed_files_json) <= ${MAX_STORED_CHANGED_FILES_JSON_BYTES}
  THEN ${storedCaseSql("changed_files_json", CELLS.sessions.changed_files_json, {
    value: "json_array_length(changed_files_json)",
    absent: "0",
    unreadable: "1",
  })} ELSE 0 END`;

/** How many windows a connection keeps: a process shows one or two projects at a time. */
const KEPT_WINDOWS = 8;

/** @internal test-only. A window with what comparing with it has been charged so far. */
export interface KeptWindow {
  /** Absent when its lists are too long to read. */
  readonly window: BreadthWindow | undefined;
  units: number;
}

const WINDOWS = Symbol("breadth windows");

/**
 * The windows a connection keeps while its data is as it was. In a write transaction, where nothing is kept by
 * revision, the reads of one `scope` share a window.
 */
export class BreadthWindows extends DataRevisionCache<KeptWindow> {
  public constructor(
    db: DatabaseSync,
    private readonly scope?: ReadScope,
  ) {
    super(db, KEPT_WINDOWS);
  }

  protected override unkept(key: string, read: () => KeptWindow): KeptWindow {
    const shared = this.scope?.mapOf<KeptWindow>(WINDOWS);
    const window = shared?.get(key) ?? read();
    shared?.set(key, window);
    return window;
  }
}

export function appliesToBreadthOf(
  touching: number,
  { sessions, unreadable }: Pick<BreadthWindow, "sessions" | "unreadable">,
): KnowledgeAppliesToBreadth | undefined {
  if (sessions <= 0) return undefined;
  return {
    share: Math.round((touching / sessions) * 1000) / 1000,
    sessions,
    windowLimit: BREADTH_SCAN_LIMIT,
    ...(unreadable > 0 ? { unreadable } : {}),
  };
}

export function isBroadAppliesTo(touching: number, sessions: number): boolean {
  return sessions >= MIN_BREADTH_SESSIONS && touching / sessions > BROAD_APPLIES_TO_SHARE;
}

/** The files of one Session, by its place in the window, that hold an anchor. */
interface Holder {
  readonly session: number;
  readonly files: string[];
}

/** The project's newest focused Sessions. What was worked out for one rule is kept for the next. */
export interface BreadthWindow {
  readonly sessions: number;
  /** Newest Sessions whose files nobody can read: they take a place in the window and are in no other number. */
  readonly unreadable: number;
  readonly context: PathContext;
  readonly lists: readonly ListedFiles[];
  /** How long the lists are together. */
  readonly characters: number;
  /** By file, the path the project's patterns are compared with. */
  readonly compared: Map<string, string>;
  readonly holders: Map<string, readonly Holder[]>;
  /** By pattern, the Sessions that changed a file it matches, each once. */
  readonly touching: Map<string, readonly number[]>;
}

/** @internal test-only. `undefined` when the stored lists are too long to read within the budget. */
export function breadthWindowOf(
  db: DatabaseSync,
  projectId: string,
  context: PathContext,
  budget: AppliesToBudget,
): BreadthWindow | undefined {
  const rows = prepared(
    db,
    `SELECT changed_files_json FROM ${throughIndex("idx_sessions_project_voided_completed", "s")}
       WHERE s.project_id = ? AND s.voided_at IS NULL AND ${FILE_COUNT_SQL} BETWEEN 1 AND ${CHANGED_FILES_NORMAL}
       ORDER BY s.completed_at DESC, s.walk_seq DESC
       LIMIT ?`,
  ).all(projectId, BREADTH_SCAN_LIMIT) as Array<{ changed_files_json: string }>;
  if (!rows.every((row) => chargeStoredJson(budget, row.changed_files_json))) return undefined;
  const texts = rows.map((row) => row.changed_files_json).filter((text) => !readChangedFiles(text).unreadable);
  return {
    sessions: texts.length,
    unreadable: rows.length - texts.length,
    context,
    lists: texts.map(listedFiles),
    characters: texts.reduce((total, text) => total + text.length, 0),
    compared: new Map(),
    holders: new Map(),
    touching: new Map(),
  };
}

/** `undefined` when the budget ran out. */
function comparedAs({ compared, context }: BreadthWindow, file: string, budget: AppliesToBudget): string | undefined {
  const held = compared.get(file);
  if (held !== undefined) return held;
  if (!chargeNormalizePath(budget, file, [context])) return undefined;
  const path = normalizePath(file, [context]);
  compared.set(file, path);
  return path;
}

/** The Sessions whose lists hold `anchor`, found in the text of each. */
function holdersInText({ lists }: BreadthWindow, anchor: string): Holder[] {
  return lists.flatMap((list, session) => {
    const files = filesHolding(list, [anchor]);
    return files.length > 0 ? [{ session, files }] : [];
  });
}

/** The same for many anchors in one pass, by the segments of each file. False when the budget ran out. */
function addHoldersBySegment(window: BreadthWindow, anchors: readonly string[], budget: AppliesToBudget): boolean {
  const found = new Map<string, Holder[]>(anchors.map((anchor) => [anchor, []]));
  const anchorsOf = new Map<string, string[]>();
  for (const [session, { files }] of window.lists.entries()) {
    for (const file of files()) {
      let held = anchorsOf.get(file);
      if (!held) {
        const path = comparedAs(window, file, budget);
        if (path === undefined) return false;
        held = [...new Set(["", ...segmentsOf(path)])].filter((segment) => found.has(segment));
        anchorsOf.set(file, held);
      }
      for (const anchor of held) {
        const holders = found.get(anchor)!;
        const last = holders.at(-1);
        if (last?.session === session) last.files.push(file);
        else holders.push({ session, files: [file] });
      }
    }
  }
  for (const [anchor, holders] of found) window.holders.set(anchor, holders);
  return true;
}

/** Finds the holders of the anchors not looked for yet. False when the budget ran out. */
function findHolders(window: BreadthWindow, patterns: readonly string[], budget: AppliesToBudget): boolean {
  const anchors = [...new Set(patterns.map(appliesToAnchor))].filter((anchor) => !window.holders.has(anchor));
  if (anchors.length > ANCHORS_IN_TEXT) return addHoldersBySegment(window, anchors, budget);
  for (const anchor of anchors) {
    if (!chargeAppliesTo(budget, Math.ceil(window.characters / CHARACTERS_SEARCHED_PER_UNIT))) return false;
    window.holders.set(anchor, holdersInText(window, anchor));
  }
  return true;
}

/** The Sessions that changed a file `pattern` matches; its anchor has its holders. `undefined` without the budget. */
function sessionsTouching(
  window: BreadthWindow,
  pattern: string,
  budget: AppliesToBudget,
): readonly number[] | undefined {
  const held = window.touching.get(pattern);
  if (held) return held;
  const matches = compileAppliesTo(pattern);
  const matched = new Map<string, boolean>();
  const matchesFile = (file: string): boolean => {
    let match = matched.get(file);
    if (match === undefined) {
      const path = comparedAs(window, file, budget);
      matched.set(file, (match = path !== undefined && matches(path, budget)));
    }
    return match;
  };
  const touching: number[] = [];
  for (const { session, files } of window.holders.get(appliesToAnchor(pattern))!) {
    if (!chargeAppliesTo(budget, files.length)) return undefined;
    if (files.some(matchesFile)) touching.push(session);
    if (budget.exhausted) return undefined;
  }
  window.touching.set(pattern, touching);
  return touching;
}

/**
 * @internal test-only
 * How many Sessions of the window changed a file each subject covers, by the subject's id; the subjects are of one
 * project and one context. `undefined` when the budget ran out. The write-time scan and the labels of a list share it.
 *   matches(P, file) => anchor(P) is a segment of the file's path (`appliesToAnchor`) => its key holds anchor(P)
 * so a file is compared only where its anchor is found, and of one Session only up to the first that matches.
 */
export function touchedInWindow(
  window: BreadthWindow,
  subjects: readonly Subject[],
  budget: AppliesToBudget,
): ReadonlyMap<string, number> | undefined {
  const patterns = [...new Set(subjects.flatMap((subject) => subject.patterns))];
  if (!findHolders(window, patterns, budget)) return undefined;
  for (const pattern of patterns) if (!sessionsTouching(window, pattern, budget)) return undefined;
  return new Map(
    subjects.map((subject) => [
      subject.id,
      new Set(subject.patterns.flatMap((pattern) => window.touching.get(pattern)!)).size,
    ]),
  );
}

/**
 * `touchedInWindow` for subjects of one project and one context, with the window it was counted over; what an earlier
 * read worked out at the same data is used again. A read that starts anew would be charged for that too, so all the
 * reads of a kept window share one budget (`limit` is less in tests only), and the answer is the one of a read that
 * starts anew:
 *   cost(anew) <= charged so far + cost(now) <= limit => starting anew counts to the end as well
 * for which a window is kept apart for the many anchors that are found by segment. Past the limit a read starts anew.
 */
export function breadthTouched(
  windows: BreadthWindows,
  db: DatabaseSync,
  projectId: string,
  subjects: readonly Subject[],
  limit = APPLIES_TO_MATCH_UNIT_LIMIT,
): { readonly window: BreadthWindow; readonly touched: ReadonlyMap<string, number> } | undefined {
  const { context } = subjects[0]!;
  const anchors = new Set(subjects.flatMap(({ patterns }) => patterns.map(appliesToAnchor)));
  const kept = windows.get(
    JSON.stringify([projectId, context.name, context.rootPath, anchors.size > ANCHORS_IN_TEXT]),
    () => ({ window: breadthWindowOf(db, projectId, context, createAppliesToBudget(limit)), units: 0 }),
  );
  const { window, units } = kept;
  if (!window) return undefined;
  const budget = createAppliesToBudget(limit - units);
  let touched = touchedInWindow(window, subjects, budget);
  kept.units += budget.units;
  if (!touched && units > 0) {
    const anew = { ...window, compared: new Map(), holders: new Map(), touching: new Map() };
    touched = touchedInWindow(anew, subjects, createAppliesToBudget(limit));
  }
  return touched && { window, touched };
}

export function broadAppliesToWarning(breadth: KnowledgeWriteBreadth): string {
  const percent = Math.round(breadth.share * 100);
  return (
    `appliesTo touches ${percent}% of this project's newest Sessions (${breadth.sessions} compared, at most ` +
    `${breadth.windowLimit}, with 1-${CHANGED_FILES_NORMAL} changed files), so it will often be ` +
    `flagged possibly stale and offered for unrelated tasks. ` +
    `Narrow it to the specific files or subdirectories this Knowledge is about.`
  );
}

/** Run after the write commits, never inside its transaction. */
export function scanAppliesToBreadth(
  db: DatabaseSync,
  projectId: string,
  context: PathContext,
  appliesTo: readonly string[],
  windows = new BreadthWindows(db),
): AppliesToBreadthScan {
  const subject = subjectOf(context, appliesTo);
  if (subject.patterns.length === 0) return { broad: false, unchecked: false };
  const found = breadthTouched(windows, db, projectId, [subject]);
  if (!found) return { broad: false, unchecked: true };
  const { sessions } = found.window;
  const count = found.touched.get(subject.id)!;
  const breadth = appliesToBreadthOf(count, found.window);
  const broad = isBroadAppliesTo(count, sessions);
  return { ...(breadth ? { breadth: { ...breadth, broad } } : {}), broad, unchecked: false };
}
