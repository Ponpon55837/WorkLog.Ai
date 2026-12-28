// Prototype only (advice for #659 phase 4, candidates.overlap). Not product code.
//
// The product scores a candidate c against a record o as
//   score(c, o) = 0.5 * OC(title_c, title_o) + 0.5 * OC(text_c, text_o),   OC(A, B) = |A ∩ B| / min(|A|, |B|), 0 if empty
// where text = tokens(title) ∪ tokens(body[0..4000)). So title ⊆ text, and
//   score >= 0.3 > 0  =>  |text_c ∩ text_o| >= 1
// Every record that can pass shares a token with the candidate: the posting lists of the candidate's tokens hold them
// all (inverted index, candidate generation), and the two intersections are counts over those lists, so the score is
// computed from integers alone and equals the full comparison exactly. Cost: sum over t in text_c of df(t) index rows.
import type { DatabaseSync } from "node:sqlite";
import { tokenize } from "../../../packages/storage/src/search-text.js";

export const THRESHOLD = 0.3;
const PER_CANDIDATE = 3;
const BODY_CHARS = 4_000;

export interface Scope {
  projectId: string;
  requestId: string;
  createdAtOrBefore: string;
}
export interface Candidate {
  title: string;
  body: string;
}
export interface Overlap {
  type: "knowledge" | "candidate";
  id: string;
  status: string;
  score: number;
}
type Row = { type: "knowledge" | "candidate"; id: string; title: string; body: string; status: string };
type Tokens = { title: Set<string>; text: Set<string> };

const KNOWLEDGE_SCOPE = `FROM knowledge k WHERE k.project_id = ? AND k.status IN ('active', 'archived') AND k.created_at <= ?
  AND NOT EXISTS (SELECT 1 FROM knowledge_candidates c WHERE c.request_id = ? AND c.knowledge_id = k.id)`;
const CANDIDATE_SCOPE = `FROM knowledge_candidates WHERE project_id = ? AND status IN ('proposed', 'rejected')
  AND request_id <> ? AND created_at <= ?`;

function tokensOf(title: string, body: string): Tokens {
  const titleTokens = new Set(tokenize(title));
  const text = new Set(titleTokens);
  for (const token of tokenize(body.slice(0, BODY_CHARS))) text.add(token);
  return { title: titleTokens, text };
}

function coefficient(shared: number, left: number, right: number): number {
  return left === 0 || right === 0 ? 0 : shared / Math.min(left, right);
}

function shared(left: Set<string>, right: Set<string>): number {
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let count = 0;
  for (const token of small) if (large.has(token)) count += 1;
  return count;
}

const round = (score: number) => Math.round(score * 100) / 100;

/** The product's comparison (knowledge-candidate-overlap.ts at 83025d174) with the window as a parameter. */
export function fullScan(
  db: DatabaseSync,
  scope: Scope,
  candidates: readonly Candidate[],
  limit: number,
): { overlaps: Overlap[][]; cut: boolean; rowsRead: number } {
  const knowledge = db
    .prepare(
      `SELECT 'knowledge' AS type, k.id, k.title, k.body, k.status ${KNOWLEDGE_SCOPE} ORDER BY k.updated_at DESC, k.id ASC LIMIT ?`,
    )
    .all(scope.projectId, scope.createdAtOrBefore, scope.requestId, limit + 1) as Row[];
  const pending = db
    .prepare(
      `SELECT 'candidate' AS type, id, title, body, status ${CANDIDATE_SCOPE} ORDER BY created_at DESC, id ASC LIMIT ?`,
    )
    .all(scope.projectId, scope.requestId, scope.createdAtOrBefore, limit + 1) as Row[];
  const rows = [...knowledge.slice(0, limit), ...pending.slice(0, limit)];
  const existing = rows.map((row) => ({ row, tokens: tokensOf(row.title, row.body) }));
  const overlaps = candidates.map((candidate) => {
    const tokens = tokensOf(candidate.title, candidate.body);
    return existing
      .flatMap(({ row, tokens: other }) => {
        const score =
          0.5 * coefficient(shared(tokens.title, other.title), tokens.title.size, other.title.size) +
          0.5 * coefficient(shared(tokens.text, other.text), tokens.text.size, other.text.size);
        return score >= THRESHOLD ? [{ row, score }] : [];
      })
      .sort((left, right) => right.score - left.score || left.row.id.localeCompare(right.row.id))
      .slice(0, PER_CANDIDATE)
      .map(({ row, score }) => ({ type: row.type, id: row.id, status: row.status, score: round(score) }));
  });
  return { overlaps, cut: knowledge.length > limit || pending.length > limit, rowsRead: rows.length };
}

/** The derived index: a small integer per record, one row per (token, record), and each record's two set sizes. */
export function createIndex(db: DatabaseSync): void {
  db.exec(`
    CREATE TABLE proto_overlap_docs (
      doc INTEGER PRIMARY KEY, type INTEGER NOT NULL, id TEXT NOT NULL, title_size INTEGER NOT NULL, text_size INTEGER NOT NULL
    );
    CREATE TABLE proto_overlap_tokens (
      project_id TEXT NOT NULL, token TEXT NOT NULL, doc INTEGER NOT NULL, in_title INTEGER NOT NULL,
      PRIMARY KEY (project_id, token, doc)
    ) WITHOUT ROWID;
  `);
}

const TYPE = { knowledge: 0, candidate: 1 } as const;
const TYPE_NAME = ["knowledge", "candidate"] as const;

/** Indexes every record of both tables, whatever its status: status and time are read from the record when it scores. */
export function buildIndex(db: DatabaseSync): { records: number; postings: number } {
  const addToken = db.prepare("INSERT INTO proto_overlap_tokens VALUES (?, ?, ?, ?)");
  const addDoc = db.prepare("INSERT INTO proto_overlap_docs VALUES (?, ?, ?, ?, ?)");
  let records = 0;
  let postings = 0;
  db.exec("BEGIN");
  for (const [table, type] of [
    ["knowledge", TYPE.knowledge],
    ["knowledge_candidates", TYPE.candidate],
  ] as const) {
    const rows = db.prepare(`SELECT id, project_id, title, body FROM ${table}`).all() as Array<{
      id: string;
      project_id: string;
      title: string;
      body: string;
    }>;
    for (const row of rows) {
      const { title, text } = tokensOf(row.title, row.body);
      records += 1;
      addDoc.run(records, type, row.id, title.size, text.size);
      for (const token of text) addToken.run(row.project_id, token, records, title.has(token) ? 1 : 0);
      postings += text.size;
    }
  }
  db.exec("COMMIT");
  return { records, postings };
}

const IN_KNOWLEDGE_SCOPE = `SELECT k.status FROM knowledge k WHERE k.id = ? AND k.project_id = ? AND k.status IN ('active', 'archived')
  AND k.created_at <= ? AND NOT EXISTS (SELECT 1 FROM knowledge_candidates c WHERE c.request_id = ? AND c.knowledge_id = k.id)`;
const IN_CANDIDATE_SCOPE = `SELECT status FROM knowledge_candidates WHERE id = ? AND project_id = ? AND status IN ('proposed', 'rejected')
  AND created_at <= ? AND request_id <> ?`;

/**
 * The same answer as `fullScan(…, Infinity)`, from the index: steps = posting rows read + records looked up.
 * The product's sort is stable over knowledge rows then candidate rows, so ties on (score, id) keep that order here.
 */
export function indexed(
  db: DatabaseSync,
  scope: Scope,
  candidates: readonly Candidate[],
): { overlaps: Overlap[][]; postings: number; lookups: number } {
  const hits = db.prepare(
    `SELECT d.type, d.id, h.text_shared, h.title_shared, d.title_size, d.text_size
     FROM (SELECT t.doc, COUNT(*) AS text_shared, SUM(t.in_title AND json_extract(c.value, '$[1]')) AS title_shared
           FROM json_each(?) c
           CROSS JOIN proto_overlap_tokens t ON t.project_id = ? AND t.token = json_extract(c.value, '$[0]')
           GROUP BY t.doc) h
     JOIN proto_overlap_docs d ON d.doc = h.doc`,
  );
  const inScope = [db.prepare(IN_KNOWLEDGE_SCOPE), db.prepare(IN_CANDIDATE_SCOPE)];
  let postings = 0;
  let lookups = 0;
  const overlaps = candidates.map((candidate) => {
    const tokens = tokensOf(candidate.title, candidate.body);
    const sent = JSON.stringify([...tokens.text].map((token) => [token, tokens.title.has(token) ? 1 : 0]));
    const rows = hits.all(sent, scope.projectId) as Array<{
      type: 0 | 1;
      id: string;
      text_shared: number;
      title_shared: number;
      title_size: number;
      text_size: number;
    }>;
    const scored = rows
      .flatMap((row) => {
        postings += row.text_shared;
        const score =
          0.5 * coefficient(row.title_shared, tokens.title.size, row.title_size) +
          0.5 * coefficient(row.text_shared, tokens.text.size, row.text_size);
        return score >= THRESHOLD ? [{ row, score }] : [];
      })
      .sort(
        (left, right) =>
          right.score - left.score || left.row.id.localeCompare(right.row.id) || left.row.type - right.row.type,
      );
    const kept: Overlap[] = [];
    for (const { row, score } of scored) {
      if (kept.length === PER_CANDIDATE) break;
      lookups += 1;
      const found = inScope[row.type]!.get(row.id, scope.projectId, scope.createdAtOrBefore, scope.requestId) as
        { status: string } | undefined;
      if (found) kept.push({ type: TYPE_NAME[row.type], id: row.id, status: found.status, score: round(score) });
    }
    return kept;
  });
  return { overlaps, postings, lookups };
}
