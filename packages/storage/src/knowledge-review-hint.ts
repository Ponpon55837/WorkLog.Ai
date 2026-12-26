import type { DatabaseSync } from "node:sqlite";
import { isAppliesToGlob, type KnowledgeReviewHint } from "@work-intelligence/core";
import { truncateText } from "@work-intelligence/shared";
import {
  APPLIES_TO_GRANT_FACTOR,
  hasAppliesToSql,
  appliesToPairEstimate,
  chargeAppliesTo,
  chargeNormalizePath,
  chargeStoredJson,
  classifyAppliesTo,
  compileAppliesTo,
  grantAppliesTo,
  MAX_STORED_CHANGED_FILES_JSON_BYTES,
  type AppliesToBudget,
  type AppliesToMatcher,
} from "./applies-to-match.js";
import { throughIndex } from "./database-schema.js";
import { AppliesToCandidates, type AppliesToCandidateRow } from "./query/applies-to-candidates.js";
import { SESSION_PATHS } from "./projector/session-paths.js";
import { catchUpForRead } from "./projector/read-gate.js";
import { runReadTransaction } from "./sqlite-transaction.js";
import { forkMarks } from "./knowledge-forks.js";
import { LIST_SEARCH_CHARGE_FUNCTION, registerListSearchFunctions, runListSearchScan } from "./list-search-scan.js";
import { CHANGED_FILES_NORMAL } from "./search-repository.js";
import { parseChangedFiles } from "./session-record-codecs.js";
import { normalizePath, type PathContext } from "./search-text.js";
import { LIVE_FEEDBACK_SQL } from "./query/validity.js";
import { byIdList, idListJson } from "./query/single-candidate.js";
import { LAST_CONFIRMATION_SQL, lastConfirmationOf } from "./knowledge-feedback.js";

export interface KnowledgeReviewFocus {
  projectId: string;
  sessionId: string;
  completedAt: string;
  changedFiles: readonly string[];
  project: PathContext;
}

export interface KnowledgeToReview {
  hints: KnowledgeReviewHint[];
  truncated: boolean;
}

type KnowledgeAppliesToRow = AppliesToCandidateRow & {
  id: string;
  title: string;
  updated_at: string;
  created_at: string;
  session_id: string | null;
  last_confirmed_at: string | null;
  last_confirmed_session_id: string | null;
};
type SessionSinceRow = { id: string; completed_at: string; changed_files_json: string | null };
type Candidate = { row: KnowledgeAppliesToRow; strength: number; path: string; appliesTo: string; patterns: string[] };
type Decision = "open" | "touched" | "newly";
type OpenCandidate = {
  candidate: Candidate;
  since: string;
  own: Set<string | null>;
  decision: Decision;
};

const KNOWLEDGE_TO_REVIEW_LIMIT = 3;
const KNOWLEDGE_TO_REVIEW_TITLE_CHARS = 120;
const EXACT_STRENGTH = 1;
const GLOB_STRENGTH = 0.8;
const MIN_FRAGMENT_LENGTH = 3;
/** Any part of a required run is required too, so a shorter fragment still narrows correctly and bounds instr(). */
const MAX_FRAGMENT_LENGTH = 64;
/**
 * Above this, narrowing in SQL costs more than it saves, so every later Session is parsed (and charged) instead.
 * @internal test-only (exported)
 */
export const MAX_SCAN_FRAGMENTS = 16;
const MAX_GRANTED_PATTERNS = 32;

/**
 * The walk back's read: one text whatever the data. The required fragments are one JSON array parameter, any of which
 * a Session's files must contain, and a flag parameter says whether to narrow at all (`? = 0` passes every row without
 * calling the charge function).
 */
const SESSIONS_SINCE_SQL = `SELECT id, completed_at,
       CASE WHEN octet_length(changed_files_json) <= ${MAX_STORED_CHANGED_FILES_JSON_BYTES}
            THEN changed_files_json END AS changed_files_json
FROM sessions
WHERE project_id = ? AND voided_at IS NULL AND completed_at > ? AND id <> ?
  AND (? = 0 OR CASE WHEN NOT ${LIST_SEARCH_CHARGE_FUNCTION}(octet_length(changed_files_json))
                       OR EXISTS (SELECT 1 FROM json_each(?) WHERE instr(lower(changed_files_json), value) > 0)
                     THEN 1 ELSE 0 END)
ORDER BY completed_at DESC, id DESC`;

/**
 * The project's Sessions completed after `after`, other than `excludedSessionId`, newest first. With `fragments`, only
 * those whose stored files contain one of them, plus any row the active list-search scan refuses as above its bound
 * (its files are then NULL); without, every one.
 * @internal test-only (exported; selectNewlyInDoubt is its caller)
 */
export function sessionsSince(
  db: DatabaseSync,
  projectId: string,
  after: string,
  excludedSessionId: string,
  fragments: readonly string[] | undefined,
): Iterable<SessionSinceRow> {
  return db
    .prepare(SESSIONS_SINCE_SQL)
    .iterate(
      projectId,
      after,
      excludedSessionId,
      fragments ? 1 : 0,
      JSON.stringify(fragments ?? []),
    ) as Iterable<SessionSinceRow>;
}

/**
 * The characters a fragment may hold: those SQLite's ASCII lower() and String.prototype.toLowerCase() reach from the
 * same characters only. toLowerCase() also turns U+0130 into "i\u0307" and U+212A into "k", which lower() leaves as they
 * are, so "i" and "k" are out. The test derives this set over every code point.
 * @internal test-only (exported)
 */
export const FRAGMENT_RUN = /[a-hjl-z0-9._-]+/g;

/**
 * A run in the lowercased stored files of every Session the pattern's matcher hits, so SQL may drop rows without it.
 * A glob's literal runs are each in every path it matches. A plain pattern also matches a path that is a whole-segment
 * suffix of it, so only its last segment is in every such path (all five relations of plainStrength keep it whole).
 * The pattern and the files go through the same normalizePath, which removes only a prefix and a line suffix, so the
 * run is in toLowerCase() of the raw text. Each FRAGMENT_RUN character there came from itself or its ASCII capital, one
 * character each, so the run is also in lower() of the stored JSON, which writes these characters unescaped.
 * @internal test-only (exported; selectNewlyInDoubt is its caller)
 */
export function requiredFragment(pattern: string): string | undefined {
  const required = isAppliesToGlob(pattern) ? pattern : pattern.slice(pattern.lastIndexOf("/") + 1);
  const runs = required.match(FRAGMENT_RUN) ?? [];
  const longest = runs.reduce((best, run) => (run.length > best.length ? run : best), "");
  return longest.length >= MIN_FRAGMENT_LENGTH ? longest.slice(0, MAX_FRAGMENT_LENGTH) : undefined;
}

function selectNewlyInDoubt(
  db: DatabaseSync,
  focus: KnowledgeReviewFocus,
  contexts: PathContext[],
  candidates: Candidate[],
  budget: AppliesToBudget,
): { selected: Candidate[]; truncated: boolean } {
  const open: OpenCandidate[] = [];
  const matchers = new Map<string, AppliesToMatcher>();
  for (const candidate of candidates) {
    const { row, patterns } = candidate;
    const since =
      row.last_confirmed_at && row.last_confirmed_at > row.created_at ? row.last_confirmed_at : row.created_at;
    // A backfilled Session that finished before the Knowledge was confirmed does not put it in doubt.
    if (focus.completedAt <= since) continue;
    for (const pattern of patterns) {
      if (!matchers.has(pattern)) matchers.set(pattern, compileAppliesTo(pattern, budget));
    }
    if (budget.exhausted) return { selected: [], truncated: true };
    open.push({ candidate, since, own: new Set([row.session_id, row.last_confirmed_session_id]), decision: "open" });
  }
  if (open.length === 0) return { selected: [], truncated: false };
  const patternCharacters = open.reduce(
    (total, { candidate }) => total + candidate.patterns.reduce((sum, pattern) => sum + pattern.length, 0),
    0,
  );
  if (!chargeAppliesTo(budget, patternCharacters + 1)) return { selected: [], truncated: true };
  const fragments = open.flatMap(({ candidate }) => candidate.patterns.map(requiredFragment));
  const distinct = [...new Set(fragments)];
  const narrowed = fragments.every((fragment) => fragment !== undefined) && distinct.length <= MAX_SCAN_FRAGMENTS;
  const earliest = open.reduce((min, entry) => (entry.since < min ? entry.since : min), open[0]!.since);
  // A no-op on a store's connection, which defines it when it opens.
  registerListSearchFunctions(db);
  let incomplete = false;
  const settle = (completedAt: string): boolean => {
    let newly = 0;
    for (const entry of open) {
      if (entry.decision === "open" && completedAt <= entry.since) entry.decision = "newly";
      if (entry.decision === "touched") continue;
      if (entry.decision === "open") return false;
      newly += 1;
      if (newly === KNOWLEDGE_TO_REVIEW_LIMIT) return true;
    }
    return true;
  };
  runListSearchScan(
    db,
    narrowed ? distinct.length : 1,
    () => {
      for (const session of sessionsSince(
        db,
        focus.projectId,
        earliest,
        focus.sessionId,
        narrowed ? (distinct as string[]) : undefined,
      )) {
        if (budget.exhausted) return;
        grantAppliesTo(budget, APPLIES_TO_GRANT_FACTOR * open.length);
        if (!chargeAppliesTo(budget, open.length) || settle(session.completed_at)) return;
        if (session.changed_files_json === null) {
          // Above the load bound: its files cannot be compared, so open candidates stay open.
          incomplete = true;
          return;
        }
        if (!chargeStoredJson(budget, session.changed_files_json, true)) return;
        const files: string[] = [];
        const listed = parseChangedFiles(session.changed_files_json);
        // A broad Session never starts possiblyStale, so it cannot be the one that already did.
        if (listed.length > CHANGED_FILES_NORMAL) continue;
        for (const file of listed) {
          if (!chargeNormalizePath(budget, file, contexts, true)) return;
          const normalized = normalizePath(file, contexts);
          if (normalized) files.push(normalized);
        }
        const eligible = open.filter(
          (entry) => entry.decision === "open" && session.completed_at > entry.since && !entry.own.has(session.id),
        );
        if (eligible.length === 0) continue;
        const patterns = [...new Set(eligible.flatMap((entry) => entry.candidate.patterns))];
        const fileCharacters = files.reduce((total, file) => total + file.length, 0);
        grantAppliesTo(
          budget,
          APPLIES_TO_GRANT_FACTOR *
            patterns
              .slice(0, MAX_GRANTED_PATTERNS)
              .reduce(
                (total, pattern) => total + files.length * appliesToPairEstimate(0, pattern.length) + fileCharacters,
                0,
              ),
        );
        const touches = new Set<string>();
        for (const pattern of patterns) {
          const matches = matchers.get(pattern)!;
          if (files.some((file) => matches(file, budget))) touches.add(pattern);
          if (budget.exhausted) return;
        }
        for (const entry of eligible) {
          if (entry.candidate.patterns.some((pattern) => touches.has(pattern))) entry.decision = "touched";
        }
      }
      for (const entry of open) if (entry.decision === "open") entry.decision = "newly";
    },
    MAX_STORED_CHANGED_FILES_JSON_BYTES,
  );
  const truncated = incomplete || budget.exhausted;
  const selected: Candidate[] = [];
  for (const entry of open) {
    if (selected.length === KNOWLEDGE_TO_REVIEW_LIMIT || entry.decision === "open") break;
    if (entry.decision === "newly") selected.push(entry.candidate);
  }
  return { selected, truncated };
}

/** The latest confirmation is computed from the reports, so only of the records a changed path names. */
function addLastConfirmations(db: DatabaseSync, candidates: readonly Candidate[]): void {
  if (candidates.length === 0) return;
  const rows = db
    .prepare(
      `SELECT k.id, ${LAST_CONFIRMATION_SQL("k")}
       FROM ${byIdList("sqlite_autoindex_knowledge_1", "k")} ON k.id = ids.value`,
    )
    .all(idListJson(candidates.map(({ row }) => row.id))) as Array<{ id: string; last_confirmation: string | null }>;
  const byId = new Map(rows.map((row) => [row.id, row]));
  for (const { row } of candidates) {
    const confirmed = lastConfirmationOf(byId.get(row.id)!);
    row.last_confirmed_at = confirmed.at;
    row.last_confirmed_session_id = confirmed.sessionId;
  }
}

export function findKnowledgeToReview(db: DatabaseSync, focus: KnowledgeReviewFocus): KnowledgeToReview {
  const contexts = [focus.project];
  const files = new Map<string, string>();
  for (const file of focus.changedFiles) {
    const key = normalizePath(file, contexts);
    if (key && !files.has(key)) files.set(key, file);
  }
  if (files.size === 0) return { hints: [], truncated: false };
  // A broad Session does not set possiblyStale, so it puts nothing in doubt.
  if (focus.changedFiles.length > CHANGED_FILES_NORMAL) return { hints: [], truncated: false };
  // Without one there is nothing to answer about: no write after the finalize, and no state of the path tables to report.
  const any = db
    .prepare(
      `SELECT 1 FROM ${throughIndex("idx_knowledge_project_status_updated_walk", "knowledge")}
       WHERE project_id = ? AND status = 'active' AND ${hasAppliesToSql("applies_to_json")} LIMIT 1`,
    )
    .get(focus.projectId);
  if (!any) return { hints: [], truncated: false };
  // The finalize is committed: a failed catch-up only leaves the projection behind, which the answer then says.
  try {
    catchUpForRead(db, [SESSION_PATHS], { readOnly: false });
  } catch {
    // `reviewWithin` reads how far behind it is.
  }
  return runReadTransaction(db, () => reviewWithin(db, focus, contexts, files));
}

/** In one snapshot with the state of the projection the candidates come from. */
function reviewWithin(
  db: DatabaseSync,
  focus: KnowledgeReviewFocus,
  contexts: PathContext[],
  files: ReadonlyMap<string, string>,
): KnowledgeToReview {
  const covering = new AppliesToCandidates(db, focus.projectId, contexts, [...files.keys()], ["active"]);
  const { budget } = covering;
  const candidates: Candidate[] = [];
  for (const row of covering.rows<KnowledgeAppliesToRow>(
    "k.id, k.title, k.updated_at, k.created_at, k.session_id",
    `k.project_id = ? AND k.status = 'active' AND (k.session_id IS NULL OR k.session_id <> ?)
       AND NOT EXISTS (SELECT 1 FROM knowledge_feedback f
                       WHERE f.knowledge_id = k.id AND f.session_id = ? AND ${LIVE_FEEDBACK_SQL("f")})`,
    [focus.projectId, focus.sessionId, focus.sessionId],
  )) {
    let best = { strength: 0, path: "", appliesTo: "" };
    const patterns: string[] = [];
    for (const { raw, pattern } of covering.entries(row, contexts)) {
      patterns.push(pattern);
      const isGlob = classifyAppliesTo(pattern, budget);
      if (isGlob === undefined) break;
      const matches = isGlob ? compileAppliesTo(pattern, budget) : undefined;
      for (const [key, path] of files) {
        let strength = 0;
        if (matches) strength = matches(key, budget) ? GLOB_STRENGTH : 0;
        else if (chargeAppliesTo(budget, 1 + pattern.length)) strength = pattern === key ? EXACT_STRENGTH : 0;
        if (strength > best.strength) best = { strength, path, appliesTo: raw };
      }
    }
    if (budget.exhausted) break;
    if (best.strength > 0) candidates.push({ row, patterns, ...best });
  }
  addLastConfirmations(db, candidates);
  candidates.sort(
    (left, right) =>
      right.strength - left.strength ||
      right.row.updated_at.localeCompare(left.row.updated_at) ||
      left.row.id.localeCompare(right.row.id),
  );
  const { selected, truncated } = selectNewlyInDoubt(db, focus, contexts, candidates, budget);
  const forks = forkMarks(
    db,
    selected.map(({ row }) => row.id),
  );
  const hints: KnowledgeReviewHint[] = selected.map((candidate) => ({
    id: candidate.row.id,
    title: truncateText(candidate.row.title, KNOWLEDGE_TO_REVIEW_TITLE_CHARS),
    ...(forks.has(candidate.row.id) ? { forked: true } : {}),
    path: candidate.path,
    ...(candidate.appliesTo === candidate.path ? {} : { appliesTo: candidate.appliesTo }),
  }));
  return { hints, truncated: truncated || covering.completeness().state !== "complete" };
}
