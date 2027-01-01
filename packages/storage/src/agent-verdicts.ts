import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import type { KnowledgeVerdictRefusal } from "@work-intelligence/core";
import { nextDecisionSequence, readKnowledgeRevision } from "./agent-decision-order.js";
import { throughIndex } from "./database-schema.js";
import { ownStatusSql } from "./knowledge-own-status.js";
import { LIVE_FEEDBACK_SQL } from "./query/validity.js";
import { recordKeyOf } from "./record-key.js";
import { CELLS } from "./stored-cells.js";
import { storedCaseSql, storedEntriesSql } from "./stored-cell-sql.js";

/**
 * One Agent verdict is one `agent_review_request_items` row, and the Knowledge audit row (and confirmation report) its
 * write leaves carries that row's ID: `audit(d) = the knowledge_audit row whose id is d.id`. It is the link an overturn
 * compares by, needs no column, and travels with an export.
 */
export type VerdictId = string;

interface Change {
  id: string;
  action: string;
  occurred_at: string;
  from_version: string | null;
  from_status: string | null;
  to_version: string | null;
  to_status: string | null;
}

const AUDIT = CELLS.knowledge_audit;
/** The changed fields of `a`; where nobody can read them the text may be one. */
const CHANGED_OR_ALL_SQL = storedCaseSql("a.changed_fields_json", AUDIT.changed_fields_json, {
  value: "a.changed_fields_json",
  absent: "'[]'",
  unreadable: `'["body"]'`,
});

/** A snapshot nobody can read holds no version and no status: its write is not on the path back. */
const snapshotValueSql = (snapshot: string, field: "updatedAt" | "status") =>
  storedCaseSql(snapshot, AUDIT.before_json, {
    value: `json_extract(${snapshot}, '$.${field}')`,
    absent: "NULL",
    unreadable: "NULL",
  });

/**
 * The status changes behind the row a Knowledge record has now, newest first. Each audit row names the row version it
 * was written over and the one it wrote (`updatedAt`, which every write advances, on every computer), so the walk goes
 * from the row back through them. What an import brought beside a row it did not replace is not on that path. Two
 * computers can write one version each over the same row: the status tells them apart, and where it does not, the write
 * of `verdictId` comes second, so nothing is claimed for it.
 */
function statusChanges(db: DatabaseSync, knowledgeId: string, verdictId: VerdictId): Change[] {
  const changes = db
    .prepare(
      `SELECT a.id, a.action, a.occurred_at, ${snapshotValueSql("a.before_json", "updatedAt")} AS from_version,
              ${snapshotValueSql("a.before_json", "status")} AS from_status,
              ${snapshotValueSql("a.after_json", "updatedAt")} AS to_version,
              ${snapshotValueSql("a.after_json", "status")} AS to_status
       FROM ${throughIndex("idx_knowledge_audit_knowledge_occurred", "a")}
       WHERE a.knowledge_id = ? ORDER BY to_version DESC, a.id = ?, a.sequence DESC`,
    )
    .all(knowledgeId, verdictId) as unknown as Change[];
  const row = db
    .prepare(`SELECT updated_at, ${ownStatusSql()} AS status FROM knowledge WHERE id = ?`)
    .get(knowledgeId) as { updated_at: string; status: string } | undefined;
  const behind: Change[] = [];
  let version = row?.updated_at ?? null;
  let status = row?.status ?? null;
  for (const change of changes) {
    if (version === null) break;
    // A write without an audit row (reported feedback) leaves a gap: the next one down is the latest not after it.
    if (change.to_version === null || change.to_version > version || change.to_status !== status) continue;
    behind.push(change);
    version = change.from_version;
    status = change.from_status;
  }
  return behind.filter((change) => change.action === "archived" || change.action === "restored");
}

/**
 * The archive verdict `d` made, while the archived state of a Knowledge record is that one: `audit(d)` is the record's
 * last status change. A verdict from before the link existed has no such row: its own archive is one of
 * those dated at or after the verdict, so when the first of them is also the last change, that is it; otherwise nothing
 * is claimed.
 */
export function standingArchive(
  db: DatabaseSync,
  knowledgeId: string,
  verdict: { id: VerdictId; decided_at: string | null },
): { id: string } | undefined {
  const changes = statusChanges(db, knowledgeId, verdict.id);
  const last = changes[0];
  if (last?.action !== "archived") return undefined;
  if (db.prepare("SELECT 1 FROM knowledge_audit WHERE id = ?").get(verdict.id))
    return last.id === verdict.id ? last : undefined;
  const since = changes.filter(
    (change) => change.action === "archived" && change.occurred_at >= (verdict.decided_at ?? ""),
  );
  return last === since.at(-1) ? last : undefined;
}

/** A convention mark an archive withdrew: when it was given, and the text it was given to. */
export type WithdrawnMark = Partial<Record<"confirmedAt" | "title" | "body", string | null>>;

/** mark(a) = the convention mark in `before(a)`, when `a` withdrew it; the archive's own audit row says both. */
export function markWithdrawnBy(db: DatabaseSync, archive: { id: string }): WithdrawnMark | undefined {
  return db
    .prepare(
      `SELECT json_extract(before_json, '$.conventionConfirmedAt') AS confirmedAt,
              json_extract(before_json, '$.title') AS title, json_extract(before_json, '$.body') AS body
       FROM knowledge_audit
       WHERE id = ? AND ${storedCaseSql("before_json", AUDIT.before_json, { value: "1", absent: "0", unreadable: "0" })}
         AND EXISTS (SELECT 1 FROM json_each(${storedEntriesSql("changed_fields_json", AUDIT.changed_fields_json)}) WHERE value = 'convention')`,
    )
    .get(archive.id) as WithdrawnMark | undefined;
}

/** The mark that an archived record lost with the last of its archives that took one. */
export function markLostToArchive(db: DatabaseSync, knowledgeId: string): WithdrawnMark | undefined {
  for (const change of statusChanges(db, knowledgeId, "")) {
    const mark = change.action === "archived" ? markWithdrawnBy(db, change) : undefined;
    if (mark?.confirmedAt) return mark;
  }
  return undefined;
}

/**
 * How a person stands behind a Knowledge record, read from what is stored: `overturned` when they reversed an Agent's
 * verdict on it; `confirmed` when it is their convention, they accepted or promoted it, or it has a live manual
 * confirmation no Agent verdict made. A confirmation from before the link names no author, so it counts as a
 * person's.
 */
export function personStanding(db: DatabaseSync, knowledgeId: string): "confirmed" | "overturned" | undefined {
  const row = db
    .prepare(
      `SELECT
         EXISTS (SELECT 1 FROM ${throughIndex("idx_agent_review_items_overturned", "i")}
                 WHERE i.project_id = k.project_id AND i.item_kind = 'knowledge' AND i.item_id = k.id
                   AND i.overturned_at IS NOT NULL) AS overturned,
         COALESCE(k.convention_confirmed_at, '') <> ''
         OR EXISTS (SELECT 1 FROM knowledge_feedback f
                    WHERE f.knowledge_id = k.id AND f.kind = 'manual_confirm' AND ${LIVE_FEEDBACK_SQL("f")}
                      AND NOT EXISTS (SELECT 1 FROM agent_review_request_items i WHERE i.id = f.id))
         OR EXISTS (SELECT 1 FROM knowledge_candidates c
                    WHERE k.idempotency_key = 'knowledge-candidate-' || c.id AND c.knowledge_id = k.id
                      AND c.id = substr(k.idempotency_key, 21) AND c.reviewed_by IS NOT 'agent')
         OR EXISTS (SELECT 1 FROM session_decisions d
                    WHERE d.session_id = k.session_id AND d.knowledge_id = k.id AND d.reviewed_by IS NOT 'agent')
           AS confirmed
       FROM knowledge k WHERE k.id = ?`,
    )
    .get(knowledgeId) as { overturned: number; confirmed: number } | undefined;
  if (row?.overturned) return "overturned";
  return row?.confirmed ? "confirmed" : undefined;
}

/**
 * Whether a rule a verdict created is someone else's decision by now: a person stands behind it, or an audit row no
 * Agent verdict wrote archived it, restored it or changed its title or body. An audit row does not say who wrote it, so
 * an Agent's edit through a general tool counts too; fields that cannot be read count as a change of the text.
 */
export function takenOver(db: DatabaseSync, knowledgeId: string): boolean {
  if (personStanding(db, knowledgeId) !== undefined) return true;
  return (
    db
      .prepare(
        `SELECT 1 FROM ${throughIndex("idx_knowledge_audit_knowledge_occurred", "a")}
         WHERE a.knowledge_id = ?
           AND NOT EXISTS (SELECT 1 FROM agent_review_request_items i WHERE i.id = a.id)
           AND (a.action IN ('archived', 'restored')
                OR (a.action = 'updated'
                    AND EXISTS (SELECT 1 FROM json_each(${CHANGED_OR_ALL_SQL})
                                WHERE value IN ('title', 'body'))))
         LIMIT 1`,
      )
      .get(knowledgeId) !== undefined
  );
}

/**
 * The one check of a general Knowledge tool, before anything is written: a `review` carries the `seen` of the current
 * state of the record it names, and a record a person stands behind is written only with one. `touched`: what the write
 * would archive, or the confirmed one; of those a person stands behind only the `named` one, and only by an archive, a
 * confirmation or a replacement (`alone`). `verdict`: whether one of them was judged.
 */
export function judgeDirectWrite(
  db: DatabaseSync,
  write: { named: string; touched: readonly string[]; alone: boolean; review: { seen: string } | undefined },
): { verdict: boolean } | { refusal: KnowledgeVerdictRefusal; knowledgeId: string } {
  const { named, touched, alone, review } = write;
  if (review && review.seen !== readKnowledgeRevision(db, named)) return { refusal: "read_again", knowledgeId: named };
  let verdict = false;
  for (const id of touched) {
    const standing = personStanding(db, id);
    if (!standing) continue;
    if (standing === "overturned") return { refusal: "overturned_by_person", knowledgeId: id };
    if (id !== named || !alone) return { refusal: "person_only", knowledgeId: id };
    if (!review) return { refusal: "review_needed", knowledgeId: id };
    verdict = true;
  }
  return { verdict };
}

/**
 * Stores a general tool's verdict as a review request of one item, born completed, so the list a person overturns from,
 * its count and the overturn read it like any other. Nobody sent it a key, so its key is its address, as an import gives
 * a request. In the write's transaction.
 */
export function recordDirectVerdict(
  db: DatabaseSync,
  verdict: {
    id: VerdictId;
    projectId: string;
    knowledgeId: string;
    verdict: "confirm" | "archive" | "supersede";
    seen: string;
    /** Empty for a confirmation given without one. */
    reason: string;
    successorId?: string;
    at: string;
  },
): void {
  const requestId = randomUUID();
  db.prepare(
    `INSERT INTO agent_review_requests
       (id, project_id, idempotency_key, status, requested_at, started_at, completed_at, item_count, omitted_count,
        completion_pages_json)
     VALUES (?, ?, ?, 'completed', ?, ?, ?, 1, 0, '{"total":0,"items":[]}')`,
  ).run(requestId, verdict.projectId, recordKeyOf(requestId), verdict.at, verdict.at, verdict.at);
  db.prepare(
    `INSERT INTO agent_review_request_items
       (id, request_id, project_id, item_kind, item_id, position, fingerprint, verdict, outcome, reason, knowledge_id,
        decided_at, decision_sequence)
     VALUES (?, ?, ?, 'knowledge', ?, 0, ?, ?, 'applied', ?, ?, ?, ?)`,
  ).run(
    verdict.id,
    requestId,
    verdict.projectId,
    verdict.knowledgeId,
    verdict.seen,
    verdict.verdict,
    verdict.reason,
    verdict.successorId ?? null,
    verdict.at,
    nextDecisionSequence(db, verdict.projectId, "knowledge", verdict.knowledgeId),
  );
}
