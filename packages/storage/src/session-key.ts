import type { DatabaseSync } from "node:sqlite";
import type {
  FinalizeIdempotencyConflictResult,
  FinalizeKeyCandidate,
  FinalizeKeyQuestion,
} from "@work-intelligence/core";
import { throughIndex } from "./database-schema.js";
import { deletionsUnderKey, isDeletedSession } from "./deletion-record.js";
import { readFinalizeCell } from "./finalize-log-entry.js";
import { prepared } from "./prepared-statements.js";
import { byIdList, idListJson, SESSION_BY_KEY } from "./query/single-candidate.js";
import { SESSION_VERIFICATION_SQL } from "./query/validity.js";
import { recordKeyOf, recordNamedBy } from "./record-key.js";

/** How many records a question offers, and how much of each summary: the answer names the exact total. */
const OFFERED_RECORDS = 5;
const OFFERED_SUMMARY_LENGTH = 200;

interface KeyQuestion {
  readonly cause: FinalizeKeyQuestion;
  readonly candidates?: FinalizeIdempotencyConflictResult["candidates"];
}

/** What the key of a finalize means in its project: one record, a question to the caller, or (undefined) a new record. */
export type KeyMeaning = { readonly id: string } | { readonly question: KeyQuestion };

/** A Session a key was used for: here, or on the computer that made it. */
interface KeyedSession {
  id: string;
  made_here: 0 | 1;
  cell: string | null;
}

/** Made here first, then the latest. Parameters: the key and the project, then the project and the key. */
const KEYED_SESSIONS_SQL = `
  SELECT s.id, 1 AS made_here, s.completed_at, s.request_fingerprint AS cell
    FROM ${SESSION_BY_KEY} WHERE s.idempotency_key = ? AND s.project_id = ?
  UNION ALL
  SELECT s.id, 0, s.completed_at, s.request_fingerprint
    FROM ${throughIndex("idx_sessions_first_key", "s")} WHERE s.project_id = ? AND s.first_idempotency_key = ?
  ORDER BY made_here DESC, completed_at DESC, id`;

const OFFERED_SQL = `
  SELECT s.id, s.title, substr(s.summary, 1, ${OFFERED_SUMMARY_LENGTH}) AS summary, s.completed_at,
      ${SESSION_VERIFICATION_SQL("s")} = 'in_progress' AS in_progress
    FROM ${byIdList("sqlite_autoindex_sessions_1", "s")} ON s.id = ids.value`;

/** The Sessions of a project that a key was used for, here or on the computer that made them. */
export function sessionsUnderKey(db: DatabaseSync, projectId: string, key: string): KeyedSession[] {
  return prepared(db, KEYED_SESSIONS_SQL).all(key, projectId, projectId, key) as unknown as KeyedSession[];
}

function offered(db: DatabaseSync, sessions: readonly KeyedSession[]): FinalizeKeyCandidate[] {
  const shown = sessions.slice(0, OFFERED_RECORDS);
  const rows = prepared(db, OFFERED_SQL).all(idListJson(shown.map(({ id }) => id))) as unknown as Array<{
    id: string;
    title: string;
    summary: string;
    completed_at: string;
    in_progress: 0 | 1;
  }>;
  const byId = new Map(rows.map((row) => [row.id, row]));
  return shown.map(({ id, made_here }) => {
    const { title, summary, completed_at, in_progress } = byId.get(id)!;
    return {
      sessionId: id,
      idempotencyKey: recordKeyOf(id),
      title,
      summary,
      completedAt: completed_at,
      inProgress: in_progress === 1,
      madeHere: made_here === 1,
    };
  });
}

/** The record an address names, which is here, was deleted, or is on another computer. */
function addressedRecord(db: DatabaseSync, projectId: string, id: string): KeyMeaning {
  const here = prepared(
    db,
    `SELECT 1 FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ? AND s.project_id = ?`,
  ).get(id, projectId);
  if (here) return { id };
  return { question: { cause: isDeletedSession(db, id) ? "record_deleted" : "record_not_here" } };
}

/**
 * The record a call under a key is for:
 *
 *   key = record:<id>            that record, wherever it was made; never a new one
 *   S = the records under key    a record written from this very call (the print), whatever else S holds
 *   S empty                      a new record
 *   S = { r }, r made here       r
 *   otherwise                    a question: a key two computers chose apart names no one record
 *
 * S holds the permanently deleted records too, of which only the count is known.
 *
 * Cost: a seek per place a key is kept, and the calls of the records found.
 */
export function meaningOfKey(
  db: DatabaseSync,
  projectId: string,
  key: string,
  fingerprint?: string,
): KeyMeaning | undefined {
  const named = recordNamedBy(key);
  if (named !== undefined) return addressedRecord(db, projectId, named);
  const sessions = sessionsUnderKey(db, projectId, key);
  const repeated =
    fingerprint !== undefined && sessions.find(({ cell }) => readFinalizeCell(cell).fingerprint === fingerprint);
  if (repeated) return { id: repeated.id };
  const deleted = deletionsUnderKey(db, projectId, key);
  const [first] = sessions;
  if (!first) return deleted === 0 ? undefined : { question: { cause: "record_deleted" } };
  if (sessions.length === 1 && deleted === 0 && first.made_here) return { id: first.id };
  return {
    question: {
      cause: "which_record",
      candidates: { items: offered(db, sessions), total: sessions.length, deleted },
    },
  };
}

/**
 * What a call under a key writes: the start record it completes, or a new record (none exists). Undefined for a call
 * that writes nothing: its record is finished, or its key is a question.
 */
export function recordToWrite(
  db: DatabaseSync,
  projectId: string,
  key: string,
): { existing?: { id: string; checkout: string | null } } | undefined {
  const meant = meaningOfKey(db, projectId, key);
  if (!meant) return {};
  if ("question" in meant) return undefined;
  const { status, ...existing } = db
    .prepare(
      `SELECT s.id, s.checkout, ${SESSION_VERIFICATION_SQL("s")} AS status
         FROM ${throughIndex("sqlite_autoindex_sessions_1", "s")} WHERE s.id = ?`,
    )
    .get(meant.id) as { id: string; checkout: string | null; status: string };
  return status === "in_progress" ? { existing } : undefined;
}

const QUESTIONS = {
  which_record:
    "這個 idempotencyKey 在這個專案已有別的電腦記的紀錄，或不只一筆紀錄用過，無法確認這次是哪一件工作，這次沒有寫入任何內容。candidates 裡有這次的同一件工作時，用那一筆的 idempotencyKey（record:…）重送；都不是同一件時，改用新的 idempotencyKey 另記一筆。",
  record_not_here:
    "這個 idempotencyKey 指定的紀錄不在這台電腦的這個專案，這次沒有寫入任何內容；請先匯入那台電腦的專案資料檔，再重送。record: 開頭的 idempotencyKey 只用來指既有的紀錄，新的工作要自己取另一個。",
  record_deleted:
    "這個 idempotencyKey 的紀錄已被使用者永久刪除，這次沒有寫入任何內容。同一件工作不要再記一次；另一件工作請改用新的 idempotencyKey。",
} as const;

/** The answer to a call whose key is a question. It names records of the call's own project only. */
export function keyQuestionAnswer(idempotencyKey: string, question: KeyQuestion): FinalizeIdempotencyConflictResult {
  return {
    outcome: "idempotency_conflict",
    idempotencyKey,
    ...question,
    reason: QUESTIONS[question.cause],
  };
}
