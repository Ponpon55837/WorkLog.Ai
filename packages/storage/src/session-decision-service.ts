import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { normalizeDecisionText, pairSameWords, rankBy } from "@work-intelligence/core";
import type {
  PolicyDecision,
  ProjectDataRow,
  PromoteDecisionToNewKnowledge,
  RecordKnowledgeInput,
  RecordKnowledgeResult,
  ReviewSessionDecisionInput,
  ReviewActor,
  ReviewSessionDecisionResult,
  SessionDecisionRecord,
  SessionDecisionReviewStatus,
  WorkSummaryDecisionOrigin,
} from "@work-intelligence/core";
import { nowIso } from "@work-intelligence/shared";
import { throughIndex } from "./database-schema.js";
import { joinedLeft, keepLostLeft } from "./decision-left.js";
import { prepared } from "./prepared-statements.js";
import { followUpSql, readFollowUp } from "./query/decision-follow-up.js";
import { trackedPendingDecisionsSql } from "./query/pending-decisions.js";
import { refusal } from "./policy-helper.js";
import { rowsBy } from "./project-data-file-versions.js";
import { UNDER_LOCK, writeFor } from "./observation-stamp.js";
import { moveAside, readAsStored } from "./outstanding-item-membership.js";
import { openStatusSql } from "./request-statuses.js";
import type { TextSource } from "./replaced-text.js";
import { REASON_ZH } from "./result-reason-text.js";
import { selectList } from "./session-record-codecs.js";
import type { RecordOrigin } from "./knowledge-service.js";

export interface SessionDecisionDraft {
  text: string;
  /** The text as the write sent it, where the write hid a block of it: the words the row is known by. */
  asSent?: string;
  origin: WorkSummaryDecisionOrigin | "unspecified";
}

export type SessionDecisionRow = {
  id: string;
  session_id: string;
  project_id: string;
  position: number;
  text: string;
  origin: SessionDecisionRecord["origin"];
  review_status: SessionDecisionReviewStatus;
  reviewed_at: string | null;
  knowledge_id: string | null;
  reviewed_by: ReviewActor | null;
  review_reason: string | null;
  review_request_id: string | null;
  retired_at?: string | null;
  follow_up?: string | null;
  session_title?: string;
  session_completed_at?: string;
};

const DECISION_COLUMNS = [
  "id",
  "session_id",
  "project_id",
  "position",
  "text",
  "origin",
  "review_status",
  "reviewed_at",
  "knowledge_id",
  "reviewed_by",
  "review_reason",
  "review_request_id",
  "retired_at",
] as const satisfies readonly (keyof SessionDecisionRow)[];

export const decisionColumns = selectList(DECISION_COLUMNS);

/** The columns of a list of decisions: each with what became of it. */
export const listedDecisionColumns = (alias: string): string =>
  `${decisionColumns(alias)}, ${followUpSql(alias)} AS follow_up`;

/**
 * A decision carries a verdict when someone reviewed it, it became Knowledge, an Agent review applied to it, or it is
 * in an open Agent review request. Such a row is never deleted by a rewrite or an import; it is retired instead.
 * A non-autonomous decision is confirmed by default, which is not a verdict. A request reviews its own project's
 * items (their foreign key holds the request's project) and a project has at most one open request (a unique partial
 * index), so the open-request test is two key probes: that request, then its item of this decision. Joined without
 * names, the statistics chose between scanning the items and the requests.
 */
export function DECISION_VERDICT_SQL(alias: string): string {
  return `(${alias}.reviewed_at IS NOT NULL OR ${alias}.knowledge_id IS NOT NULL OR ${alias}.review_request_id IS NOT NULL
    OR (${alias}.origin = 'agent_autonomous' AND ${alias}.review_status <> 'pending')
    OR EXISTS (SELECT 1 FROM ${throughIndex("idx_agent_review_requests_open_project", "r")}
               CROSS JOIN ${throughIndex("sqlite_autoindex_agent_review_request_items_2", "i")}
                 ON i.request_id = r.id AND i.item_kind = 'decision' AND i.item_id = ${alias}.id
               WHERE r.project_id = ${alias}.project_id AND r.status IN ${openStatusSql("agent_review_requests")}))`;
}

type VerdictValue = string | number | null | undefined;

/**
 * The in-memory form of `DECISION_VERDICT_SQL` for a decision row that is not stored here, such as an imported row, so
 * it has no open-request clause. `tests/storage/session-decisions-rewrite.test.ts` checks that the two agree.
 */
export function rowCarriesVerdict(row: {
  reviewed_at?: VerdictValue;
  knowledge_id?: VerdictValue;
  review_request_id?: VerdictValue;
  origin?: VerdictValue;
  review_status?: VerdictValue;
}): boolean {
  const set = (value: VerdictValue) => value !== null && value !== undefined;
  return (
    set(row.reviewed_at) ||
    set(row.knowledge_id) ||
    set(row.review_request_id) ||
    (row.origin === "agent_autonomous" && row.review_status !== "pending")
  );
}

/**
 * What a stored state means: only an autonomous decision waits for review, so `pending` under another origin (an
 * origin corrected after a verdict was overturned, or before 1.8.0) reads as that origin's default. The row keeps
 * `pending` and its time, which rank it against older copies at an import.
 */
export function readReviewStatus(
  status: SessionDecisionReviewStatus,
  origin: SessionDecisionRecord["origin"],
): SessionDecisionReviewStatus {
  return status === "pending" ? defaultReviewStatus(origin) : status;
}

/** The review state of a decision nobody judged: only an autonomous one waits for review. */
export function defaultReviewStatus(origin: SessionDecisionRecord["origin"]): SessionDecisionReviewStatus {
  return origin === "agent_autonomous" ? "pending" : "confirmed";
}

interface SessionDecisionDependencies {
  checkProjectRoot(projectRoot: string): PolicyDecision;
  recordKnowledge(input: RecordKnowledgeInput, origin: RecordOrigin): RecordKnowledgeResult;
}

type PromotionToNew = Extract<ReviewSessionDecisionInput, PromoteDecisionToNewKnowledge>;

export function toDecision(row: SessionDecisionRow): SessionDecisionRecord {
  return {
    id: row.id,
    sessionId: row.session_id,
    projectId: row.project_id,
    position: row.position,
    text: row.text,
    origin: row.origin,
    reviewStatus: readReviewStatus(row.review_status, row.origin),
    // A pending row keeps the time only to rank versions: nothing was reviewed.
    ...(row.review_status !== "pending" && row.reviewed_at ? { reviewedAt: row.reviewed_at } : {}),
    ...(row.knowledge_id ? { knowledgeId: row.knowledge_id } : {}),
    ...(row.review_status !== "pending" && row.reviewed_at ? { reviewedBy: row.reviewed_by ?? "user" } : {}),
    ...(row.review_reason ? { reviewReason: row.review_reason } : {}),
    ...(row.review_request_id ? { reviewRequestId: row.review_request_id } : {}),
    ...(row.retired_at ? { retiredAt: row.retired_at } : {}),
    ...(row.session_title ? { sessionTitle: row.session_title } : {}),
    ...(row.session_completed_at ? { sessionCompletedAt: row.session_completed_at } : {}),
    ...(row.follow_up ? { followUp: readFollowUp(row.follow_up) } : {}),
  };
}

type DecisionRow = {
  id: string;
  text: string;
  origin: SessionDecisionRecord["origin"];
  position: number;
  retired_at: string | null;
  left_json: string | null;
  review_status: SessionDecisionReviewStatus;
  reviewed_at: string | null;
  knowledge_id: string | null;
  review_request_id: string | null;
  verdict: number;
};

/**
 * The stored review state of a row a write keeps under `origin`. A `confirmed` that carries no verdict was only the
 * default of an origin that waits for no review, so it becomes `pending` when the origin does. A `pending` row stays as
 * it is under any origin: what it means is read with the origin (`readReviewStatus`).
 */
function keptReviewStatus(row: DecisionRow, origin: SessionDecisionRecord["origin"]): SessionDecisionReviewStatus {
  const defaulted =
    row.review_status === "confirmed" &&
    row.reviewed_at === null &&
    row.knowledge_id === null &&
    row.review_request_id === null;
  return defaulted && origin !== row.origin ? defaultReviewStatus(origin) : row.review_status;
}

function readDecisionRows(db: DatabaseSync, sessionId: string): DecisionRow[] {
  return prepared(
    db,
    `SELECT d.id, d.text, d.origin, d.position, d.retired_at, d.left_json, d.review_status, d.reviewed_at,
         d.knowledge_id, d.review_request_id, ${DECISION_VERDICT_SQL("d")} AS verdict
       FROM session_decisions d WHERE d.session_id = ? ORDER BY d.position ASC, d.id ASC`,
  ).all(sessionId) as DecisionRow[];
}

/** Among rows of one kind (live or retired) a shorter list keeps those that carry a verdict. */
export const verdictFirst = rankBy<{ verdict: number | boolean }>((row) => !row.verdict);

/**
 * Which row each decision of a written list was, if any. Rows are sought in the lexicographic order (retired, not the
 * exact words): live exact, live normalised, retired exact, retired normalised, because a retired row's verdict is
 * history and must not take the place of the row the field holds. Each tier pairs in the order of `position`, the k-th
 * with the k-th of the same key (`pairSameWords`); the rank decides only which rows a shorter list keeps.
 */
function pairDecisions(texts: readonly string[], existing: readonly DecisionRow[]): Array<DecisionRow | undefined> {
  const matched: Array<DecisionRow | undefined> = texts.map(() => undefined);
  const used = new Set<string>();
  for (const retired of [false, true]) {
    for (const keyOf of [(text: string) => text, normalizeDecisionText]) {
      const open = texts.flatMap((_text, index) => (matched[index] ? [] : [index]));
      const rows = existing.filter((row) => (row.retired_at !== null) === retired && !used.has(row.id));
      pairSameWords(
        open.map((index) => keyOf(texts[index]!)),
        rows.map((row) => ({ ...row, text: keyOf(row.text) })),
        verdictFirst,
      ).forEach((row, k) => {
        if (!row) return;
        matched[open[k]!] = row;
        used.add(row.id);
      });
    }
  }
  return matched;
}

const MAKER_ORDER = ["unspecified", "agent_autonomous", "user_requested"] as const satisfies ReadonlyArray<
  SessionDecisionRecord["origin"]
>;

/** What a decision's row says beside its words and its review. */
export interface DecisionSaid {
  origin: SessionDecisionRecord["origin"];
  left: ProjectDataRow[string] | undefined;
}

/** The maker that says the most of two rows of the same words: max over `MAKER_ORDER`. */
const joinedMaker = (one: DecisionSaid["origin"], other: DecisionSaid["origin"]) =>
  MAKER_ORDER[Math.max(MAKER_ORDER.indexOf(one), MAKER_ORDER.indexOf(other))]!;

/** When a row left its list; a row that leaves it now left after any other. */
const leftAt = (row: ProjectDataRow) =>
  typeof row.retired_at === "string" ? Date.parse(row.retired_at) : Number.POSITIVE_INFINITY;

/**
 * What a decision says beside the rows of `going`, which its list does not hold. A list that holds its words fewer times
 * than before tells of all those rows in the one that stays or comes back: what any of them left is still left, and a
 * maker any of them names still made it, unless this write says who did (`origin`). A row that left before the one it
 * is told in is not among them: that one told of it then, and may have been corrected since.
 */
export function saidOnceGone(
  going: readonly ProjectDataRow[],
): (staying: ProjectDataRow, origin?: SessionDecisionDraft["origin"]) => DecisionSaid {
  const byWords = rowsBy(
    going.map((row) => ({ ...row, text: normalizeDecisionText(String(row.text)) })),
    "text",
  );
  const makerOf = (row: ProjectDataRow) => row.origin as DecisionSaid["origin"];
  return (staying, origin = "unspecified") => {
    const same = byWords.get(normalizeDecisionText(String(staying.text))) ?? [];
    const gone = same.filter((row) => leftAt(row) >= leftAt(staying));
    return {
      origin: origin === "unspecified" ? gone.map(makerOf).reduce(joinedMaker, makerOf(staying)) : origin,
      left: gone.reduce<DecisionSaid["left"]>((left, row) => joinedLeft(left, row.left_json), staying.left_json),
    };
  };
}

/** Answers how many decisions left the list on this write and stay. */
export function replaceSessionDecisions(
  db: DatabaseSync,
  sessionId: string,
  projectId: string,
  decisions: SessionDecisionDraft[],
  {
    keepsLeftOut = false,
    source = "agent",
  }: {
    /** Whether a decision the list leaves out may be a person's: its row then stays, retired (`replaced-text.ts`). */
    keepsLeftOut?: boolean;
    source?: TextSource;
  } = {},
): { retired: number } {
  const now = nowIso();
  const existing = readDecisionRows(db, sessionId);
  const stored = readAsStored(existing, (row) => row.retired_at === null);
  // A verdict is only ever carried to the same words. A decision is the row it was by the text the write sent
  // (`asSent`), the one the row holds; `text` is what the write stores, which differs only where the write hid a block.
  const matched = pairDecisions(
    decisions.map((decision) => decision.asSent ?? decision.text),
    stored,
  );
  const used = new Set(matched.flatMap((row) => (row ? [row.id] : [])));
  const saidOf = saidOnceGone(stored.filter((row) => !used.has(row.id)));
  const unmatched = existing.filter((row) => !used.has(row.id));
  // A row retired before stays: what kept it then holds still, and this write does not know it. So does a later row of
  // its words, which tells what became of it since.
  const wordsOf = ({ text }: DecisionRow) => normalizeDecisionText(text);
  const away = new Set(stored.filter((row) => row.retired_at !== null).map(wordsOf));
  const ofAway = new Set(stored.filter((row) => away.has(wordsOf(row))).map((row) => row.id));
  const stays = (row: DecisionRow) => Boolean(row.verdict) || ofAway.has(row.id) || keepsLeftOut;
  const gone = unmatched.filter((row) => !stays(row));
  const dropped = gone.map((row) => row.id);
  const said = matched.map((row, position) => row && saidOf(row, decisions[position]!.origin));
  const retired = unmatched.filter(stays);

  const joined = matched.flatMap((row, position) => (row && said[position]!.left !== row.left_json ? [row] : []));
  keepLostLeft(db, sessionId, [...gone, ...joined], source, now);
  if (dropped.length > 0) {
    db.prepare("DELETE FROM session_decisions WHERE id IN (SELECT value FROM json_each(?))").run(
      JSON.stringify(dropped),
    );
  }
  // (session_id, position) is unique: kept rows move aside before taking their final place.
  const kept = existing.filter((row) => used.has(row.id) || stays(row));
  moveAside(
    db,
    "session_decisions",
    kept.map((row) => row.id),
    [...existing.map((row) => row.position), ...Array(decisions.length + retired.length).keys()],
  );
  const keep = prepared(
    db,
    `UPDATE session_decisions SET position = ?, text = ?, origin = ?, review_status = ?, left_json = ?, retired_at = NULL
     WHERE id = ?`,
  );
  const retire = prepared(
    db,
    "UPDATE session_decisions SET position = ?, retired_at = COALESCE(retired_at, ?) WHERE id = ?",
  );
  const insert = prepared(
    db,
    `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  );
  decisions.forEach((decision, position) => {
    const previous = matched[position];
    if (previous) {
      const { origin, left } = said[position]!;
      const status = keptReviewStatus(previous, origin);
      keep.run(position, decision.text, origin, status, left ?? null, previous.id);
      return;
    }
    insert.run(
      randomUUID(),
      sessionId,
      projectId,
      position,
      decision.text,
      decision.origin,
      defaultReviewStatus(decision.origin),
    );
  });
  retired.forEach((row, index) => retire.run(decisions.length + index, now, row.id));
  return { retired: retired.filter((row) => row.retired_at === null).length };
}

/**
 * A decision row's text is the entry of the stored work summary at its position: masking the document can change an
 * entry a write did not send, and the row must not keep what the document no longer holds.
 */
export function alignSessionDecisionTexts(db: DatabaseSync, sessionId: string, decisions: readonly string[]): void {
  const align = db.prepare(
    "UPDATE session_decisions SET text = ? WHERE session_id = ? AND position = ? AND retired_at IS NULL AND text <> ?",
  );
  decisions.forEach((text, position) => align.run(text, sessionId, position, text));
}

export class SessionDecisionService {
  public constructor(
    private readonly db: DatabaseSync,
    private readonly dependencies: SessionDecisionDependencies,
  ) {}

  public countPending(projectId?: string): number {
    return (
      prepared(this.db, `SELECT COUNT(*) AS count ${trackedPendingDecisionsSql(projectId !== undefined)}`).get(
        ...(projectId ? [projectId] : []),
      ) as { count: number }
    ).count;
  }

  /** Why another verdict than the one that stands is not written, in the caller's write transaction. */
  private reviewRefused(
    row: SessionDecisionRow,
    expectedStatus: SessionDecisionReviewStatus | undefined,
  ): ReviewSessionDecisionResult | undefined {
    if (expectedStatus !== undefined && expectedStatus !== row.review_status) {
      return { outcome: "version_conflict", decision: toDecision(row) };
    }
    const inForce = this.db.prepare("SELECT 1 FROM knowledge WHERE id = ? AND status = 'active'").get(row.knowledge_id);
    if (row.review_status !== "promoted" || !inForce) return undefined;
    const reason = row.reviewed_by === "agent" ? REASON_ZH.decisionPromotedByAgent : REASON_ZH.decisionPromotedByUser;
    return { outcome: "decision_promoted", reason, decision: toDecision(row) };
  }

  public review(input: ReviewSessionDecisionInput): ReviewSessionDecisionResult {
    const policy = this.dependencies.checkProjectRoot(input.projectRoot);
    if (!policy.allowed || !policy.project) {
      return refusal(policy, { decisionId: input.decisionId });
    }
    const projectId = policy.project.id;
    const asked = { decision: policy, identity: { decisionId: input.decisionId } };
    return writeFor(this.db, asked, UNDER_LOCK, () => {
      const row = this.db
        .prepare(`SELECT ${decisionColumns("d")} FROM session_decisions d WHERE d.id = ? AND d.project_id = ?`)
        .get(input.decisionId, projectId) as SessionDecisionRow | undefined;
      if (!row || row.origin !== "agent_autonomous") {
        return { outcome: "not_found", decisionId: input.decisionId };
      }
      if ("knowledge" in input) return this.promoteToNew(row, input, policy);
      if (input.reviewStatus === "promoted") {
        const knowledge = this.db
          .prepare("SELECT id FROM knowledge WHERE id = ? AND project_id = ? AND session_id = ?")
          .get(input.knowledgeId, row.project_id, row.session_id);
        if (!knowledge) {
          return { outcome: "not_found", decisionId: input.decisionId };
        }
      }
      const nextKnowledgeId = input.reviewStatus === "promoted" ? input.knowledgeId : null;
      if (
        row.review_status === input.reviewStatus &&
        row.knowledge_id === nextKnowledgeId &&
        row.reviewed_by !== "agent"
      ) {
        return { outcome: "session_decision_reviewed", decision: toDecision(row), duplicate: true };
      }
      const refused = this.reviewRefused(row, input.expectedStatus);
      if (refused) return refused;
      return this.storeReview(row.id, input.reviewStatus, nextKnowledgeId);
    });
  }

  /** Writes a person's verdict over whatever stood, in the caller's write transaction. */
  private storeReview(
    decisionId: string,
    reviewStatus: ReviewSessionDecisionInput["reviewStatus"],
    knowledgeId: string | null,
  ): Extract<ReviewSessionDecisionResult, { outcome: "session_decision_reviewed" }> {
    this.db
      .prepare(
        `UPDATE session_decisions
         SET review_status = ?, reviewed_at = ?, knowledge_id = ?, reviewed_by = 'user',
             review_reason = NULL, review_request_id = NULL
         WHERE id = ?`,
      )
      .run(reviewStatus, nowIso(), knowledgeId, decisionId);
    const updated = this.db
      .prepare(`SELECT ${decisionColumns("d")} FROM session_decisions d WHERE d.id = ?`)
      .get(decisionId) as SessionDecisionRow;
    return { outcome: "session_decision_reviewed", decision: toDecision(updated), duplicate: false };
  }

  /**
   * Records the Knowledge of a decision and links it, in the caller's write transaction. Sent again, it finds the
   * decision linked to the Knowledge of its key, and `recordKnowledge` tells whether that was made of the same content.
   */
  private promoteToNew(
    row: SessionDecisionRow,
    input: PromotionToNew,
    decision: PolicyDecision,
  ): ReviewSessionDecisionResult {
    const stored =
      row.reviewed_by === "user" &&
      this.db
        .prepare("SELECT 1 FROM knowledge WHERE id = ? AND project_id = ? AND idempotency_key = ?")
        .get(row.knowledge_id, row.project_id, input.knowledge.idempotencyKey) !== undefined;
    const refused = stored ? undefined : this.reviewRefused(row, input.expectedStatus);
    if (refused) return refused;
    const recorded = this.dependencies.recordKnowledge(
      { ...input.knowledge, projectRoot: input.projectRoot, sessionId: row.session_id },
      { actor: "user", decision },
    );
    if (recorded.outcome !== "knowledge_recorded") return recorded;
    if (stored) return { outcome: "session_decision_reviewed", decision: toDecision(row), duplicate: true, recorded };
    return { ...this.storeReview(row.id, "promoted", recorded.knowledge.id), recorded };
  }
}
