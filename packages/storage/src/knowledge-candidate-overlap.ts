import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeCandidateOverlap } from "@work-intelligence/core";
import {
  storedKnowledgeCandidateOverlapsSchema,
  type StoredKnowledgeCandidateOverlap,
} from "@work-intelligence/schema";
import { truncateText } from "@work-intelligence/shared";
import { throughIndex, type NamedReadIndex } from "./database-schema.js";
import { tokenize } from "./search-text.js";

export interface OverlapCandidate {
  title: string;
  body: string;
}

export interface OverlapScope {
  projectId: string;
  requestId: string;
  /** Only records that existed at the submission compare, so a replayed submission gets the same advisories. */
  createdAtOrBefore: string;
}

type ExistingRow = {
  type: "knowledge" | "candidate";
  id: string;
  title: string;
  body: string;
  status: "active" | "archived" | "proposed" | "rejected";
};

type Tokens = { title: Set<string>; text: Set<string> };

export interface StoredOverlapEntry {
  projectId: string;
  overlaps: readonly StoredKnowledgeCandidateOverlap[];
}

/** On real data the one confirmed near-duplicate pair scored 0.33 and the highest unrelated pair 0.23. */
export const KNOWLEDGE_OVERLAP_THRESHOLD = 0.3;
const OVERLAPS_PER_CANDIDATE = 3;
const OVERLAP_TITLE_CHARS = 120;
const OVERLAP_BODY_CHARS = 4_000;
/* The request's own Knowledge is listed once; a subquery per record scanned every candidate for each of them. */
const KNOWLEDGE_SCOPE_SQL = `FROM knowledge k
  WHERE k.project_id = ? AND k.status IN ('active', 'archived') AND k.created_at <= ?
    AND k.id NOT IN (SELECT c.knowledge_id FROM knowledge_candidates c WHERE c.request_id = ? AND c.knowledge_id IS NOT NULL)`;
const CANDIDATE_SCOPE_SQL = `FROM knowledge_candidates
  WHERE project_id = ? AND status IN ('proposed', 'rejected') AND request_id <> ? AND created_at <= ?`;
/** The primary-key index each overlapped record's title is read through. */
const TITLE_INDEXES = {
  knowledge: "sqlite_autoindex_knowledge_1",
  candidate: "sqlite_autoindex_knowledge_candidates_1",
} as const satisfies Record<string, NamedReadIndex>;

function tokensOf(title: string, body: string): Tokens {
  const titleTokens = new Set(tokenize(title));
  const text = new Set(titleTokens);
  for (const token of tokenize(body.slice(0, OVERLAP_BODY_CHARS))) text.add(token);
  return { title: titleTokens, text };
}

function overlapCoefficient(left: Set<string>, right: Set<string>): number {
  if (left.size === 0 || right.size === 0) return 0;
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let shared = 0;
  for (const token of small) if (large.has(token)) shared += 1;
  return shared / small.size;
}

function relationFor(status: ExistingRow["status"]): KnowledgeCandidateOverlap["relation"] {
  if (status === "archived") return "overlaps_archived";
  if (status === "rejected") return "overlaps_rejected";
  return "possible_duplicate";
}

type Match = { row: Omit<ExistingRow, "body">; score: number };

/** The higher score first, then the smaller id. */
function byRank(left: Match, right: Match): number {
  return right.score - left.score || left.row.id.localeCompare(right.row.id);
}

/** `best` stays in rank order and at most OVERLAPS_PER_CANDIDATE long. */
function keepBest(best: Match[], match: Match): void {
  if (best.length === OVERLAPS_PER_CANDIDATE && byRank(match, best[best.length - 1]!) >= 0) return;
  best.push(match);
  best.sort(byRank);
  if (best.length > OVERLAPS_PER_CANDIDATE) best.pop();
}

/**
 * Compares each candidate with every record in scope, one row at a time: O(records) time for one candidate, and only
 * the best matches held.
 */
export function findKnowledgeCandidateOverlaps(
  db: DatabaseSync,
  scope: OverlapScope,
  candidates: readonly OverlapCandidate[],
): KnowledgeCandidateOverlap[][] {
  if (candidates.length === 0) return [];
  const probes = candidates.map((candidate) => ({
    tokens: tokensOf(candidate.title, candidate.body),
    best: [] as Match[],
  }));
  const reads = [
    db
      .prepare(`SELECT 'knowledge' AS type, k.id, k.title, k.body, k.status ${KNOWLEDGE_SCOPE_SQL}`)
      .iterate(scope.projectId, scope.createdAtOrBefore, scope.requestId),
    db
      .prepare(`SELECT 'candidate' AS type, id, title, body, status ${CANDIDATE_SCOPE_SQL}`)
      .iterate(scope.projectId, scope.requestId, scope.createdAtOrBefore),
  ];
  for (const read of reads) {
    for (const value of read) {
      const { body, ...row } = value as unknown as ExistingRow;
      const other = tokensOf(row.title, body);
      for (const { tokens, best } of probes) {
        // Titles and bodies weigh the same: titles alone tie unrelated items that share a module name.
        const score =
          0.5 * overlapCoefficient(tokens.title, other.title) + 0.5 * overlapCoefficient(tokens.text, other.text);
        if (score >= KNOWLEDGE_OVERLAP_THRESHOLD) keepBest(best, { row, score });
      }
    }
  }
  return probes.map(({ best }) =>
    best.map(({ row, score }) => ({
      relation: relationFor(row.status),
      type: row.type,
      id: row.id,
      title: truncateText(row.title, OVERLAP_TITLE_CHARS),
      status: row.status,
      score: Math.round(score * 100) / 100,
    })),
  );
}

/** Ids, statuses and scores only, never a title or other text. */
export function storedOverlapsJson(overlaps: readonly KnowledgeCandidateOverlap[]): string {
  return JSON.stringify(
    storedKnowledgeCandidateOverlapsSchema.parse(
      overlaps.map(({ relation, type, id, status, score }) => ({ relation, type, id, status, score })),
    ),
  );
}

/** A damaged value is never shown and never throws. */
export function parseStoredOverlaps(value: string | null): StoredKnowledgeCandidateOverlap[] | undefined {
  if (value === null) return undefined;
  try {
    const parsed = storedKnowledgeCandidateOverlapsSchema.safeParse(JSON.parse(value));
    return parsed.success ? parsed.data : undefined;
  } catch {
    return undefined;
  }
}

export function resolveStoredOverlaps(
  db: DatabaseSync,
  entries: readonly StoredOverlapEntry[],
): KnowledgeCandidateOverlap[][] {
  const titles = new Map<string, string>();
  for (const type of ["knowledge", "candidate"] as const) {
    const pairs = entries.flatMap((entry) =>
      entry.overlaps.filter((overlap) => overlap.type === type).map((overlap) => [entry.projectId, overlap.id]),
    );
    if (pairs.length === 0) continue;
    const rows = db
      .prepare(
        `SELECT t.project_id AS projectId, t.id, t.title FROM json_each(?) pair
         CROSS JOIN ${throughIndex(TITLE_INDEXES[type], "t")} ON t.id = json_extract(pair.value, '$[1]')
         WHERE t.project_id = json_extract(pair.value, '$[0]')`,
      )
      .all(JSON.stringify(pairs)) as Array<{ projectId: string; id: string; title: string }>;
    for (const row of rows) titles.set(`${type}:${row.projectId}:${row.id}`, row.title);
  }
  return entries.map((entry) =>
    entry.overlaps.map((overlap) => {
      const title = titles.get(`${overlap.type}:${entry.projectId}:${overlap.id}`);
      return {
        relation: overlap.relation,
        type: overlap.type,
        id: overlap.id,
        ...(title === undefined ? {} : { title: truncateText(title, OVERLAP_TITLE_CHARS) }),
        status: overlap.status,
        score: overlap.score,
      };
    }),
  );
}
