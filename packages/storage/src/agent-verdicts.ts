import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { decode, type KnowledgeVerdictRefusal, type Read } from "@work-intelligence/core";
import { nextDecisionSequence, readKnowledgeRevision } from "./agent-decision-order.js";
import { throughIndex } from "./database-schema.js";
import { ownStatusSql } from "./knowledge-own-status.js";
import { LIVE_FEEDBACK_SQL } from "./query/validity.js";
import { recordKeyOf } from "./record-key.js";
import { compareSqlText } from "./sql-text-order.js";
import { CELLS } from "./stored-cells.js";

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
}

interface AuditRow extends Change {
  sequence: number;
  changed_fields_json: string;
  before_json: string | null;
  after_json: string;
}

/** What an audit row's snapshot says of the row it is of; neither where nobody can read it. */
interface RowState {
  readonly version: string | null;
  readonly status: string | null;
}

interface StatusChanges {
  /** Newest first. */
  readonly changes: readonly Change[];
  /** Nobody can read what would say which changes came before these. */
  readonly lost: boolean;
}

const AUDIT = CELLS.knowledge_audit;
const textOf = (value: unknown) => (typeof value === "string" ? value : null);

const stateOf = (snapshot: Read<{ updatedAt?: unknown; status?: unknown }>): RowState => ({
  version: snapshot.kind === "value" ? textOf(snapshot.value.updatedAt) : null,
  status: snapshot.kind === "value" ? textOf(snapshot.value.status) : null,
});

/**
 * The status changes behind the row a Knowledge record has now. Each audit row names the row version it
 * was written over and the one it wrote (`updatedAt`, which every write advances, on every computer), so the walk goes
 * from the row back through them. What an import brought beside a row it did not replace is not on that path. Two
 * computers can write one version each over the same row: the status tells them apart, and where it does not, the write
 * of `verdictId` comes second, so nothing is claimed for it. A snapshot nobody can read may be of any write the path
 * does not show, so the walk ends where one could be.
 */
function statusChanges(db: DatabaseSync, knowledgeId: string, verdictId: VerdictId): StatusChanges {
  const rows = db
    .prepare(
      `SELECT a.id, a.action, a.occurred_at, a.sequence, a.changed_fields_json, a.before_json, a.after_json
       FROM ${throughIndex("idx_knowledge_audit_knowledge_occurred", "a")} WHERE a.knowledge_id = ?`,
    )
    .all(knowledgeId) as unknown as AuditRow[];
  const written = rows.map((row) => {
    const after = decode(AUDIT.after_json, row.after_json);
    return { row, after: stateOf(after), isLost: after.kind === "unreadable" };
  });
  const someLost = written.some(({ isLost }) => isLost);
  const newestFirst = written
    .filter(({ after }) => after.version !== null)
    .sort(
      (one, other) =>
        compareSqlText(other.after.version!, one.after.version!) ||
        Number(one.row.id === verdictId) - Number(other.row.id === verdictId) ||
        other.row.sequence - one.row.sequence,
    );
  const now = db
    .prepare(`SELECT updated_at AS version, ${ownStatusSql()} AS status FROM knowledge WHERE id = ?`)
    .get(knowledgeId) as unknown as RowState | undefined;
  const changes: Change[] = [];
  let at: RowState = now ?? { version: null, status: null };
  for (const { row, after } of newestFirst) {
    // A write without an audit row (reported feedback) leaves a gap: the next one down is the latest not after it.
    if (after.version! > at.version! || after.status !== at.status) continue;
    if (after.version !== at.version && someLost) break;
    if (row.action === "archived" || row.action === "restored") changes.push(row);
    const before = decode(AUDIT.before_json, row.before_json);
    if (before.kind === "unreadable") return { changes, lost: true };
    at = stateOf(before);
    if (at.version === null) return { changes, lost: false };
  }
  return { changes, lost: someLost };
}

/**
 * The archive verdict `d` made, while the archived state of a Knowledge record is that one: `audit(d)` is the record's
 * last status change. A verdict from before the link existed has no such row: its own archive is one of
 * those dated at or after the verdict, so when the first of them is also the last change, that is it; otherwise nothing
 * is claimed. `unreadable` where the history that would tell cannot be read.
 */
export function standingArchive(
  db: DatabaseSync,
  knowledgeId: string,
  verdict: { id: VerdictId; decided_at: string | null },
): { id: string } | "unreadable" | undefined {
  const { changes, lost } = statusChanges(db, knowledgeId, verdict.id);
  const last = changes[0];
  if (!last) return lost ? "unreadable" : undefined;
  if (last.action !== "archived") return undefined;
  if (db.prepare("SELECT 1 FROM knowledge_audit WHERE id = ?").get(verdict.id))
    return last.id === verdict.id ? last : undefined;
  const since = changes.filter(
    (change) => change.action === "archived" && change.occurred_at >= (verdict.decided_at ?? ""),
  );
  if (last !== since.at(-1)) return undefined;
  return lost ? "unreadable" : last;
}

/** A convention mark an archive withdrew: when it was given, and the text it was given to. */
export interface WithdrawnMark {
  confirmedAt: string;
  title: string;
  body: string;
}

/** mark(a) = the convention mark in `before(a)`, when `a` withdrew it; the archive's own audit row says both. */
export function markWithdrawnBy(db: DatabaseSync, archive: { id: string }): WithdrawnMark | "unreadable" | undefined {
  const row = db
    .prepare("SELECT changed_fields_json, before_json FROM knowledge_audit WHERE id = ?")
    .get(archive.id) as Pick<AuditRow, "changed_fields_json" | "before_json"> | undefined;
  const fields = decode(AUDIT.changed_fields_json, row?.changed_fields_json);
  if (fields.kind === "absent" || (fields.kind === "value" && !fields.value.includes("convention"))) return undefined;
  const before = decode(AUDIT.before_json, row?.before_json);
  if (before.kind === "unreadable") return "unreadable";
  const said: { conventionConfirmedAt?: unknown; title?: unknown; body?: unknown } =
    before.kind === "value" ? before.value : {};
  const [confirmedAt, title, body] = [said.conventionConfirmedAt, said.title, said.body].map(textOf);
  // A record that was no convention lost no mark, whatever its changed fields say.
  if (!confirmedAt) return undefined;
  if (fields.kind === "unreadable" || typeof title !== "string" || typeof body !== "string") return "unreadable";
  return { confirmedAt, title, body };
}

/** The mark that an archived record lost with the last of its archives that took one. */
export function markLostToArchive(db: DatabaseSync, knowledgeId: string): WithdrawnMark | "unreadable" | undefined {
  const { changes, lost } = statusChanges(db, knowledgeId, "");
  for (const change of changes) {
    const mark = change.action === "archived" ? markWithdrawnBy(db, change) : undefined;
    if (mark) return mark;
  }
  return lost ? "unreadable" : undefined;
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
 * an Agent's edit through a general tool counts too. `unreadable` where only an edit nobody can read may be one.
 */
export function takenOver(db: DatabaseSync, knowledgeId: string): boolean | "unreadable" {
  if (personStanding(db, knowledgeId) !== undefined) return true;
  const changes = db
    .prepare(
      `SELECT a.action, a.changed_fields_json FROM ${throughIndex("idx_knowledge_audit_knowledge_occurred", "a")}
         WHERE a.knowledge_id = ? AND a.action IN ('archived', 'restored', 'updated')
           AND NOT EXISTS (SELECT 1 FROM agent_review_request_items i WHERE i.id = a.id)`,
    )
    .all(knowledgeId) as unknown as Array<Pick<AuditRow, "action" | "changed_fields_json">>;
  let isLost = false;
  for (const { action, changed_fields_json } of changes) {
    if (action !== "updated") return true;
    const fields = decode(AUDIT.changed_fields_json, changed_fields_json);
    if (fields.kind === "value" && fields.value.some((field) => field === "title" || field === "body")) return true;
    isLost ||= fields.kind === "unreadable";
  }
  return isLost && "unreadable";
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
