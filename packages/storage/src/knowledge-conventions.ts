import type { DatabaseSync } from "node:sqlite";
import { conventionAnswer, KNOWLEDGE_CONVENTION_LIMIT } from "@work-intelligence/core";
import type {
  KnowledgeConventionActor,
  KnowledgeConventionAnswer,
  KnowledgeConventionPutBack,
  KnowledgeConventionRefusal,
  KnowledgeConventionWithdrawalReason,
  KnowledgeRecord,
  SessionSideEffects,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { markLostToArchive, type WithdrawnMark } from "./agent-verdicts.js";
import { throughIndex } from "./database-schema.js";
import { conventionsInDoubt, IN_DOUBT_SQL } from "./knowledge-feedback.js";
import { insertKnowledgeAuditRow, knowledgeRowById, unreadableKnowledge } from "./knowledge-rows.js";
import { CONFIRMED_CONVENTION_SQL } from "./query/knowledge-index-sql.js";
import { toKnowledge } from "./session-record-codecs.js";

/** Which answer a later one takes the place of: a person's stands over a doubt, and both over a consequence. */
const ANSWER_WEIGHT: Record<KnowledgeConventionAnswer, number> = { consequence: 0, doubt: 1, person: 2 };

/**
 * Takes a record's mark away. A record that lost its mark earlier has the answer noted where it says more than the one
 * that stands, so nothing brings the mark back past it; one that never was a convention has nothing to answer. Whether
 * the record changed: only `conventionConfirmedAt` before it tells that a mark went.
 */
export function withdrawConvention(
  record: KnowledgeRecord,
  reason: KnowledgeConventionWithdrawalReason,
  by: KnowledgeConventionActor,
  at: string,
): boolean {
  const { conventionConfirmedAt, conventionWithdrawal: earlier } = record;
  const withdrawal = { at, by, reason };
  const saysMore = () =>
    earlier !== undefined && ANSWER_WEIGHT[conventionAnswer(withdrawal)] > ANSWER_WEIGHT[conventionAnswer(earlier)];
  if (!conventionConfirmedAt && !saysMore()) return false;
  delete record.conventionConfirmedAt;
  record.conventionWithdrawal = withdrawal;
  return true;
}

/** `CONVENTION_LOST_SQL` of a record. */
export const lostToDoubt = ({ conventionConfirmedAt, conventionWithdrawal, unreadable }: KnowledgeRecord): boolean =>
  !conventionConfirmedAt &&
  (conventionWithdrawal?.reason === "needs_review" || unreadable?.includes("conventionWithdrawal") === true);

/** What a write did to conventions, as its result says it: a list with nothing in it is left out. */
export const conventionEffects = (
  withdrawn: readonly string[],
  stillWithdrawn: readonly string[],
): Pick<SessionSideEffects, "conventionsWithdrawn" | "conventionsStillWithdrawn"> => ({
  ...(withdrawn.length > 0 ? { conventionsWithdrawn: withdrawn } : {}),
  ...(stillWithdrawn.length > 0 ? { conventionsStillWithdrawn: stillWithdrawn } : {}),
});

/**
 * A record with a convention mark is not in doubt, and one that lost its mark keeps the doubt noted: every write that
 * can add or bring back a contradiction, or take away what settled one, calls this. A mark is no content of the record (`mark` in `PROJECT_DATA_FIELDS`), so no version moves.
 * Returns those it took the mark from.
 */
export function withdrawConventionsInDoubt(db: DatabaseSync, knowledgeIds: readonly string[], at: string): string[] {
  const taken: string[] = [];
  for (const id of conventionsInDoubt(db, knowledgeIds)) {
    const before = toKnowledge(knowledgeRowById(db, id)!);
    const after = { ...before };
    if (!withdrawConvention(after, "needs_review", "system", at)) continue;
    storeConventionChange(db, before, after, at);
    if (before.conventionConfirmedAt) taken.push(id);
  }
  return taken;
}

/**
 * Stores what a doubt that stands on `record` says of its mark, in the row alone; the caller writes the audit row.
 * `taken`: it had the mark. `noted`: it had lost the mark earlier. `undefined`: nothing changed.
 */
export function noteStandingDoubt(
  db: DatabaseSync,
  record: KnowledgeRecord,
  at: string,
): "taken" | "noted" | undefined {
  const marked = record.conventionConfirmedAt !== undefined;
  if (!record.review || !withdrawConvention(record, "needs_review", "system", at)) return undefined;
  writeConventionMark(db, record);
  return marked ? "taken" : "noted";
}

/** Stores a change of the mark alone, with its audit row. */
export function storeConventionChange(
  db: DatabaseSync,
  before: KnowledgeRecord,
  after: KnowledgeRecord,
  at: string,
  /** The person's operation it is. */
  id?: string,
): void {
  const unreadableBefore = unreadableKnowledge(knowledgeRowById(db, before.id)!);
  writeConventionMark(db, after);
  insertKnowledgeAuditRow(db, {
    ...(id ? { id } : {}),
    knowledge: after,
    before,
    action: "updated",
    changedFields: ["convention"],
    occurredAt: at,
    unreadableBefore,
  });
}

export function writeConventionMark(db: DatabaseSync, record: KnowledgeRecord): void {
  db.prepare("UPDATE knowledge SET convention_confirmed_at = ?, convention_withdrawal_json = ? WHERE id = ?").run(
    record.conventionConfirmedAt ?? null,
    record.conventionWithdrawal ? JSON.stringify(record.conventionWithdrawal) : null,
    record.id,
  );
}

/** The mark an archive took; `none` where its history holds none to compare with, `unreadable` where nobody can tell. */
export type LostMark = WithdrawnMark | "none" | "unreadable";

/** The mark a person's restore of `archived` may put back; `undefined` when there is nothing to say of one. */
export function conventionToPutBack(db: DatabaseSync, archived: KnowledgeRecord): LostMark | undefined {
  const { id, conventionWithdrawal: lost } = archived;
  if (archived.unreadable?.includes("conventionWithdrawal")) return "unreadable";
  const answer = lost && conventionAnswer(lost);
  if (answer === "doubt") return "none";
  if (answer !== "consequence" || (lost?.reason !== "archived" && lost?.reason !== "superseded")) return undefined;
  return markLostToArchive(db, id) ?? "none";
}

/**
 * Gives `record`, active again and not yet stored so, the mark it lost, with its own time. `undefined` when a person
 * took the mark away on this computer, whose own history an archive made on another one does not know, or when a
 * doubt did that no longer stands: only a person marks it again. So does one where nobody can read who took it, or what
 * was marked, and that is said.
 */
export function putBackMark(
  db: DatabaseSync,
  record: KnowledgeRecord,
  mark: LostMark,
): KnowledgeConventionPutBack | undefined {
  // The mark supports the rule again, so a voided source is no reason to leave it out.
  const { review, ...supported } = record;
  const doubted = review !== undefined && review.reason !== "source_voided";
  const answer = record.conventionWithdrawal && conventionAnswer(record.conventionWithdrawal);
  if (answer === "person") return undefined;
  if (answer === "doubt") return doubted ? "needs_review" : undefined;
  if (mark === "unreadable" || record.unreadable?.includes("conventionWithdrawal")) return "unreadable";
  if (mark === "none" || record.title !== mark.title || record.body !== mark.body) return "text_changed";
  const refused = conventionRefusal(db, doubted ? record : supported);
  if (refused) return refused;
  record.conventionConfirmedAt = mark.confirmedAt;
  delete record.conventionWithdrawal;
  return "restored";
}

/** In the caller's write transaction: `putBackMark` on a record that an overturn restored. */
export function putBackConvention(
  db: DatabaseSync,
  projectId: string,
  knowledgeId: string,
  mark: LostMark,
): KnowledgeConventionPutBack | undefined {
  const row = knowledgeRowById(db, knowledgeId);
  if (row?.project_id !== projectId) return undefined;
  const before = toKnowledge(row);
  const after = { ...before };
  const said = putBackMark(db, after, mark);
  if (said === "restored") storeConventionChange(db, before, after, nowIso());
  return said;
}

/** The one check of who may be a convention, for a person who marks a record and for a mark that is put back. */
export function conventionRefusal(db: DatabaseSync, record: KnowledgeRecord): KnowledgeConventionRefusal | undefined {
  if (record.status !== "active") return "not_active";
  if (record.review) return "needs_review";
  return countConventions(db, record.projectId) >= KNOWLEDGE_CONVENTION_LIMIT ? "convention_limit_reached" : undefined;
}

export function countConventions(db: DatabaseSync, projectId: string): number {
  const { total } = db
    .prepare(
      `SELECT COUNT(*) AS total FROM ${throughIndex("idx_knowledge_conventions", "k")}
       WHERE k.project_id = ? AND ${CONFIRMED_CONVENTION_SQL("k.")} AND NOT ${IN_DOUBT_SQL("k")}`,
    )
    .get(projectId) as { total: number };
  return total;
}
