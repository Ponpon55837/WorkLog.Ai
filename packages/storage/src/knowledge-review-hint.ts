import type { DatabaseSync } from "node:sqlite";
import { isAppliesToGlob, type KnowledgeReviewHint } from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import {
  appliesToColumnSql,
  chargeAppliesTo,
  compileAppliesTo,
  createAppliesToBudget,
  settleAppliesTo,
  storedAppliesTo,
  type AppliesToBudget,
} from "./applies-to-match.js";
import { throughIndex } from "./database-schema.js";
import { forkMarks } from "./knowledge-forks.js";
import { catchUpStaleness, hasKnowledgeWithAppliesTo, readStalenessAsKept, STALE_SQL } from "./knowledge-staleness.js";
import { comparable, comparableFile, comparedContext } from "./projector/knowledge-waiting.js";
import { PROJECT_NUMBER_SQL } from "./query/single-candidate.js";
import { LIVE_FEEDBACK_SQL } from "./query/validity.js";
import { CHANGED_FILES_NORMAL } from "./search-repository.js";
import type { PathContext } from "./search-text.js";

export interface KnowledgeReviewFocus {
  projectId: string;
  sessionId: string;
  changedFiles: readonly string[];
  project: PathContext;
}

export interface KnowledgeToReview {
  hints: KnowledgeReviewHint[];
  truncated: boolean;
}

type DoubtedRow = Record<"id" | "title", string> & { applies_to_json: string | null };

/** The changed file of the Session an `appliesTo` entry covers best. */
interface Covered {
  strength: number;
  path: string;
  appliesTo: string;
}

const NOTHING: KnowledgeToReview = { hints: [], truncated: false };
const KNOWLEDGE_TO_REVIEW_LIMIT = 3;
const KNOWLEDGE_TO_REVIEW_TITLE_CHARS = 120;
const EXACT_STRENGTH = 1;
const GLOB_STRENGTH = 0.8;
/**
 * The active Knowledge that this Session put in doubt by itself: it is the latest change, later than the baseline, and
 * none before it is. Newest update first; the inner list holds only what orders it, so an unread row costs no text.
 */
const NEWLY_IN_DOUBT_SQL = `SELECT k.id, k.title, ${appliesToColumnSql("k.applies_to_json")} AS applies_to_json
  FROM (SELECT d.id, d.updated_at FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")}
    CROSS JOIN ${throughIndex("idx_knowledge_waiting_latest_session", "w")} ON w.latest_walk_seq = s.walk_seq
    CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "d")} ON d.id = w.knowledge_id
    WHERE s.id = ? AND ${STALE_SQL} AND w.previous_at IS NULL
      AND w.project = ${PROJECT_NUMBER_SQL} AND w.active = 1
      AND NOT EXISTS (SELECT 1 FROM ${throughIndex("idx_knowledge_feedback_knowledge_occurred_walk", "f")}
        WHERE f.knowledge_id = d.id AND f.session_id = ? AND ${LIVE_FEEDBACK_SQL("f")})
    ORDER BY d.updated_at DESC, d.id LIMIT -1) AS doubted
  CROSS JOIN ${throughIndex("sqlite_autoindex_knowledge_1", "k")} ON k.id = doubted.id
  ORDER BY doubted.updated_at DESC, doubted.id`;

/** The files by the form the path projection compares them in; the first spelling of each. */
function filesByKey(changedFiles: readonly string[], context: PathContext): Map<string, string> {
  const files = new Map<string, string>();
  for (const file of changedFiles) {
    const key = comparableFile(file, context);
    if (key && !files.has(key)) files.set(key, file);
  }
  return files;
}

/** The first best match in the order of the entries, then of the files; none when only a part of a plain path matches. */
function coveredBy(
  row: DoubtedRow,
  context: PathContext,
  files: ReadonlyMap<string, string>,
  budget: AppliesToBudget,
): Covered | undefined {
  const characters = [...files.keys()].reduce((total, key) => total + key.length, 0);
  let covered: Covered | undefined;
  const entries = storedAppliesTo(row.applies_to_json, [context], budget, { count: files.size, characters }, (raw) =>
    comparable(raw, context),
  );
  for (const { raw, pattern } of entries) {
    if (isAppliesToGlob(pattern)) {
      if (covered) continue;
      const matches = compileAppliesTo(pattern, budget);
      const found = [...files].find(([key]) => matches(key, budget));
      if (found) covered = { strength: GLOB_STRENGTH, path: found[1], appliesTo: raw };
    } else if (chargeAppliesTo(budget, 1 + pattern.length) && files.has(pattern)) {
      return { strength: EXACT_STRENGTH, path: files.get(pattern)!, appliesTo: raw };
    }
  }
  return covered;
}

function toHint({ id, title }: DoubtedRow, { path, appliesTo }: Covered): KnowledgeReviewHint {
  return {
    id,
    title: truncateText(title, KNOWLEDGE_TO_REVIEW_TITLE_CHARS),
    path,
    ...(appliesTo === path ? {} : { appliesTo }),
  };
}

/** Exact matches go first, so the rows after enough of those cannot be listed and are not read. */
function newlyInDoubt(db: DatabaseSync, focus: KnowledgeReviewFocus, files: ReadonlyMap<string, string>) {
  const context = comparedContext(focus.project);
  const budget = createAppliesToBudget();
  const exact: KnowledgeReviewHint[] = [];
  const others: KnowledgeReviewHint[] = [];
  const rows = db
    .prepare(NEWLY_IN_DOUBT_SQL)
    .iterate(focus.sessionId, focus.projectId, focus.sessionId) as Iterable<DoubtedRow>;
  for (const row of rows) {
    const before = { ...budget };
    const covered = coveredBy(row, context, files, budget);
    settleAppliesTo(budget, before);
    if (budget.exhausted) break;
    if (!covered) continue;
    (covered.strength === EXACT_STRENGTH ? exact : others).push(toHint(row, covered));
    if (exact.length === KNOWLEDGE_TO_REVIEW_LIMIT) break;
  }
  const shown = [...exact, ...others].slice(0, KNOWLEDGE_TO_REVIEW_LIMIT);
  const forks = forkMarks(
    db,
    shown.map(({ id }) => id),
  );
  const hints = shown.map(({ id, title, ...at }) => ({
    id,
    title,
    ...(forks.has(id) ? { forked: true as const } : {}),
    ...at,
  }));
  return { hints, truncated: budget.exhausted };
}

export function findKnowledgeToReview(db: DatabaseSync, focus: KnowledgeReviewFocus): KnowledgeToReview {
  const files = filesByKey(focus.changedFiles, comparedContext(focus.project));
  // A Session with too many files to count puts nothing in doubt.
  if (files.size === 0 || focus.changedFiles.length > CHANGED_FILES_NORMAL) return NOTHING;
  // Without one there is nothing to answer about: no write after the finalize, and no state of the path tables to report.
  if (!hasKnowledgeWithAppliesTo(db, focus.projectId)) return NOTHING;
  // The finalize is committed: a failed catch-up only leaves the projection behind, which the answer then says.
  try {
    catchUpStaleness(db);
  } catch {
    // `pending` tells how far behind it is.
  }
  return readStalenessAsKept(db, [focus.projectId], ({ pending, told }) => {
    const found = told ? newlyInDoubt(db, focus, files) : NOTHING;
    return { hints: found.hints, truncated: found.truncated || pending !== undefined };
  });
}
