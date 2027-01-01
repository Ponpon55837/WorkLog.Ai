import type { DatabaseSync } from "node:sqlite";
import {
  combineCompleteness,
  compareBinary,
  COMPLETE,
  identifiersIn,
  mergedIssueSpansIn,
  sharesIdentifier,
  spansOverlap,
  type PendingCompleteness,
  type ScanCompleteness,
} from "@work-intelligence/core";
import { MAX_STORED_CHANGED_FILES_JSON_BYTES } from "./applies-to-match.js";
import { segmentsOf } from "./applies-to-keys.js";
import { throughIndex } from "./database-schema.js";
import { filesHolding, filesIn, listedFiles } from "./listed-files.js";
import type { OutstandingItemFocus } from "./outstanding-item-service.js";
import { createPathQueryCounter } from "./path-query-counter.js";
import { prepared, rowsOf } from "./prepared-statements.js";
import { SESSION_PATHS } from "./projector/session-paths.js";
import { windowHit } from "./query/scan-window.js";
import { perTrackedProject } from "./query/single-candidate.js";
import { parseQueryWords, pathKeys, type PathContext } from "./search-text.js";
import { readChangedFiles } from "./stored-json.js";
import { createTermCounter } from "./term-counter.js";

/** One item of the answer: its marks, not its content. */
interface RelatedPendingPick {
  id: string;
  possiblyDone: boolean;
  /** The index of the first next step that names one of the item's issues. */
  possibleDuplicateOf?: number;
}

export interface RelatedPendingAnswer {
  picks: RelatedPendingPick[];
  total: number;
  /** Every live pending item in scope, `excludeSourceSessionId`'s aside: absent when the request names nothing. */
  pending?: number;
  completeness: ScanCompleteness;
}

/** What a request compares pending items with, normalized and cut to the caller limits. */
interface RelatedPendingQuestion {
  terms: string[];
  paths: string[];
  /** The key of a stored path, as `paths` are; a path many Sessions changed is worked out once. */
  keyOf: (stored: string) => string;
  sources: string[];
  identifiers: Set<string>;
  nextStepSpans: Array<ReturnType<typeof mergedIssueSpansIn>>;
}

/** The part of an item's score and place that is its source Session's, worked out once for all of its items. */
interface SourceFacts {
  completedAt: string;
  words: number;
  recalled: number;
  paths: number;
  /** Its list of changed files is above the read bound, so its paths were not compared. */
  filesSkipped: boolean;
  /** Nobody can read a part of its list, so an item that only its paths would relate is not found. */
  filesUnreadable: boolean;
}

interface SourceRow {
  id: string;
  completed_at: string;
  title: string;
  summary: string;
  files: string | null;
}

interface ItemRow {
  id: string;
  source_session_id: string;
  position: number;
  text: string;
}

interface ScoredItem extends RelatedPendingPick {
  sessionId: string;
  completedAt: string;
  position: number;
  score: number;
}

type Compare = (left: ScoredItem, right: ScoredItem) => number;

const TEXT_WEIGHT = 3;
const TITLE_WEIGHT = 0.5;
const SUMMARY_WEIGHT = 0.25;
const PATH_WEIGHT = 10;
const SOURCE_WEIGHT_STEPS = 20;

const RELATED_PENDING_LIMIT = 5;
const MAX_LEADING_DUPLICATES = 3;
const CHANGED_FILES_WINDOW_ID = "outstanding.changedFiles";

/** What every answer by path says of a Session whose list nobody can read: the index of paths passes it over. */
const PATHS_SKIPPED: PendingCompleteness = { state: "pending", projection: SESSION_PATHS.name, reason: "skipped" };

/** With more last segments than this, the key of every file costs less than a search for each of them. */
const SEGMENTS_IN_TEXT = 12;

const TASK_CHARACTERS = 2_000;
const MAX_TERMS = 24;
const MAX_PATHS = 20;
const MAX_SOURCES = 20;

function firstDistinct<T>(values: Iterable<T>, count: number): T[] {
  return [...new Set(values)].slice(0, count);
}

function pathContexts(db: DatabaseSync, projectId: string | undefined): PathContext[] {
  return prepared(
    db,
    `SELECT name, root_path AS rootPath FROM projects WHERE status = 'tracked' ${projectId ? "AND id = ?" : ""}`,
  ).all(...(projectId ? [projectId] : [])) as unknown as PathContext[];
}

/** Undefined when the request names nothing to compare with. */
function relatedPendingQuestion(db: DatabaseSync, input: OutstandingItemFocus): RelatedPendingQuestion | undefined {
  const words = parseQueryWords((input.task ?? "").slice(0, TASK_CHARACTERS));
  const keyOf = pathKeys(input.paths?.length ? pathContexts(db, input.projectId) : []);
  const question: RelatedPendingQuestion = {
    terms: firstDistinct(
      words.flatMap((word) => word.terms),
      MAX_TERMS,
    ),
    paths: firstDistinct((input.paths ?? []).map(keyOf).filter(Boolean), MAX_PATHS),
    keyOf,
    sources: firstDistinct(input.sourceSessionIds ?? [], MAX_SOURCES),
    identifiers: identifiersIn(input.identifierText ?? ""),
    nextStepSpans: (input.nextSteps ?? []).map(mergedIssueSpansIn),
  };
  const { terms, paths, sources, identifiers, nextStepSpans } = question;
  return terms.length || paths.length || sources.length || identifiers.size || nextStepSpans.some((s) => s.length)
    ? question
    : undefined;
}

/**
 * The facts of every live source Session with a pending item in scope; a Session left out takes its items with it. A path
 * asked for and a stored one match only where both have the last segment of the first, so the other files get no key.
 */
function readSources(
  db: DatabaseSync,
  input: OutstandingItemFocus,
  { terms, paths, keyOf, sources }: RelatedPendingQuestion,
): Map<string, SourceFacts> {
  const countTerms = createTermCounter(terms);
  const countPaths = createPathQueryCounter(paths);
  const segments = [...new Set(paths.map((path) => segmentsOf(path).at(-1) ?? ""))];
  const filesOf = (json: string) =>
    segments.length > SEGMENTS_IN_TEXT ? filesIn(json) : filesHolding(listedFiles(json), segments);
  const recalled = new Map(sources.map((id, index) => [id, (SOURCE_WEIGHT_STEPS - index) / SOURCE_WEIGHT_STEPS]));
  const rows = rowsOf<SourceRow>(
    db,
    `SELECT s.id, s.completed_at,
              ${terms.length ? "s.title" : "''"} AS title,
              ${terms.length ? "substr(s.summary, 1, 2000)" : "''"} AS summary,
              ${
                paths.length
                  ? `CASE WHEN octet_length(s.changed_files_json) <= ${MAX_STORED_CHANGED_FILES_JSON_BYTES}
                          THEN s.changed_files_json END`
                  : "'[]'"
              } AS files
       FROM ${perTrackedProject("idx_open_sessions_order", "o", input.projectId !== undefined)}
       CROSS JOIN ${throughIndex("sqlite_autoindex_sessions_1", "s")} ON s.id = o.session_id
       WHERE o.kind = 'outstanding' AND o.session_id <> ?`,
    [...(input.projectId === undefined ? [] : [input.projectId]), input.excludeSourceSessionId ?? ""],
  );
  const facts = new Map<string, SourceFacts>();
  for (const row of rows)
    facts.set(row.id, {
      completedAt: row.completed_at,
      words: countTerms(row.title) * TITLE_WEIGHT + countTerms(row.summary) * SUMMARY_WEIGHT,
      recalled: recalled.get(row.id) ?? 0,
      paths: row.files === null ? 0 : countPaths(filesOf(row.files).map(keyOf)) * PATH_WEIGHT,
      filesSkipped: row.files === null,
      filesUnreadable: readChangedFiles(row.files).unreadable,
    });
  return facts;
}

/** The newest Session first (time, then ID), then position, then ID. */
const inDisplayOrder: Compare = (left, right) =>
  compareBinary(right.completedAt, left.completedAt) ||
  compareBinary(right.sessionId, left.sessionId) ||
  left.position - right.position ||
  compareBinary(left.id, right.id);

const bestFirst: Compare = (left, right) =>
  Number(right.possiblyDone) - Number(left.possiblyDone) || right.score - left.score || inDisplayOrder(left, right);

/** Keeps the first `limit` items by `compare` of all that pass through, in order. */
function keepFirst(kept: ScoredItem[], item: ScoredItem, compare: Compare, limit: number): void {
  let place = kept.length;
  while (place > 0 && compare(item, kept[place - 1]!) < 0) place -= 1;
  if (place === limit) return;
  kept.splice(place, 0, item);
  if (kept.length > limit) kept.pop();
}

/** The mark and score of an item by its own text and its source Session's facts. */
function itemScorer(question: RelatedPendingQuestion): (row: ItemRow, source: SourceFacts) => ScoredItem {
  const countTerms = createTermCounter(question.terms);
  const { identifiers, nextStepSpans } = question;
  const namesIssue = nextStepSpans.some((spans) => spans.length);
  const stepOf = (text: string) => {
    const spans = mergedIssueSpansIn(text);
    return nextStepSpans.findIndex((stepSpans) => spansOverlap(stepSpans, spans));
  };
  return (row, source) => {
    const step = namesIssue ? stepOf(row.text) : -1;
    return {
      id: row.id,
      sessionId: row.source_session_id,
      completedAt: source.completedAt,
      position: row.position,
      // In this order the sum rounds as it always has, so equal inputs keep their ties.
      score: countTerms(row.text) * TEXT_WEIGHT + source.words + source.recalled + source.paths,
      possiblyDone: sharesIdentifier(row.text, identifiers),
      ...(step < 0 ? {} : { possibleDuplicateOf: step }),
    };
  };
}

/** The items of the same Sessions (`readSources`), so none of a voided Session is read. */
function readItems(db: DatabaseSync, { projectId, excludeSourceSessionId }: OutstandingItemFocus): Iterable<ItemRow> {
  return rowsOf<ItemRow>(
    db,
    `SELECT i.id, i.source_session_id, i.position, i.text
       FROM ${perTrackedProject("idx_open_sessions_order", "o", projectId !== undefined)}
       CROSS JOIN ${throughIndex("idx_outstanding_items_project_status", "i")}
         ON i.project_id = +o.project_id AND i.status = 'pending' AND i.source_session_id = +o.session_id
       WHERE o.kind = 'outstanding' AND o.session_id <> ?`,
    [...(projectId === undefined ? [] : [projectId]), excludeSourceSessionId ?? ""],
  );
}

/**
 * Scores every pending item in scope. With R the items of a score above 0, D those that share an issue or version with
 * the work, and N the first three, in display order, that name an issue of a next step: the answer is N, then the best
 * of D, then of R, and `total` is |R ∪ D ∪ N|. At most three of the best five are in N, so five are enough to fill the
 * places after it. One pass; cost: the text of each item, and of each source Session once. The Sessions with a pending
 * item are `open_sessions`, which holds the live ones alone and is written with the item, never behind it.
 */
export function relatedPendingAnswer(db: DatabaseSync, input: OutstandingItemFocus): RelatedPendingAnswer {
  const question = relatedPendingQuestion(db, input);
  if (!question) return { picks: [], total: 0, completeness: COMPLETE };
  const sources = readSources(db, input, question);
  const excluded = new Set(input.excludeItemIds);
  const scoreItem = itemScorer(question);
  const isRelated = (item: ScoredItem) => item.score > 0 || item.possiblyDone;
  const best: ScoredItem[] = [];
  const leading: ScoredItem[] = [];
  const skipped = new Set<SourceFacts>();
  let unreadable = false;
  let related = 0;
  let pending = 0;
  for (const row of readItems(db, input)) {
    pending += 1;
    if (excluded.has(row.id)) continue;
    const source = sources.get(row.source_session_id)!;
    if (source.filesSkipped) skipped.add(source);
    unreadable ||= source.filesUnreadable;
    const item = scoreItem(row, source);
    if (item.possibleDuplicateOf !== undefined) keepFirst(leading, item, inDisplayOrder, MAX_LEADING_DUPLICATES);
    if (!isRelated(item)) continue;
    related += 1;
    keepFirst(best, item, bestFirst, RELATED_PENDING_LIMIT);
  }
  const cut = skipped.size
    ? [windowHit(CHANGED_FILES_WINDOW_ID, skipped.size, MAX_STORED_CHANGED_FILES_JSON_BYTES, "work_budget")]
    : [];
  return {
    picks: [...leading, ...best.filter((item) => !leading.includes(item))].slice(0, RELATED_PENDING_LIMIT),
    total: related + leading.filter((item) => !isRelated(item)).length,
    pending,
    completeness: combineCompleteness(unreadable ? PATHS_SKIPPED : COMPLETE, cut) as ScanCompleteness,
  };
}
