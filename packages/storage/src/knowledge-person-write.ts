import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  KNOWLEDGE_CONTENT_FIELDS,
  KNOWLEDGE_WRITE_BASIS,
  type KnowledgePersonWrite,
  type KnowledgeRecord,
  type KnowledgeSeen,
  type KnowledgeSnapshot,
  type KnowledgeVersionConflictResult,
  type ReplayConflictResult,
  type UpdateKnowledgeInput,
} from "@work-intelligence/core";
import { prepared } from "./prepared-statements.js";
import { REASON_ZH } from "./result-reason-text.js";
import { withKnowledgeDefaults } from "./session-record-codecs.js";
import { readFields } from "./stored-fields.js";

/** What the audit row of an operation says it stored. */
export interface StoredOperation {
  after: KnowledgeSnapshot;
  changedFields: readonly string[];
}

type SeenField = keyof KnowledgeSeen;

/** What an update rests on: the fields it writes over, and what the judgements it carries rest on. */
export function basisOf(input: UpdateKnowledgeInput): readonly SeenField[] {
  return [
    ...KNOWLEDGE_CONTENT_FIELDS.filter((field) => input[field] !== undefined),
    ...(input.confirm ? KNOWLEDGE_WRITE_BASIS.confirm : []),
    ...(input.status === undefined ? [] : KNOWLEDGE_WRITE_BASIS.status),
  ];
}

export function sameContent(
  one: KnowledgeSeen,
  other: KnowledgeSeen,
  fields: readonly SeenField[] = KNOWLEDGE_CONTENT_FIELDS,
): boolean {
  return fields.every((field) => isDeepStrictEqual(one[field], other[field]));
}

/**
 * In the caller's write transaction: why a person's write is not to be stored, or `undefined` when it is. The fields
 * are compared and not `change_seq`, which also moves for a report or a source voided: a person who read the same words
 * would be refused. Asked before a write is answered as already done: such an answer leaves no trace of the operation,
 * so a second sending would undo what somebody else decided after it.
 */
export function staleWrite(
  current: KnowledgeRecord,
  { basedOn }: KnowledgePersonWrite,
  fields: readonly SeenField[],
): KnowledgeVersionConflictResult | undefined {
  if (!basedOn || sameContent(basedOn, current, fields)) return undefined;
  return { outcome: "version_conflict", reason: REASON_ZH.knowledgeChangedSinceRead, knowledge: current };
}

/**
 * What the operation of this key stored, which is its audit row, when it was this write of this record,
 * a refusal when the key stands for another, `undefined` when it is new.
 */
export function sentBefore(
  db: DatabaseSync,
  knowledgeId: string,
  { operationId }: KnowledgePersonWrite,
  asked: (stored: StoredOperation) => boolean,
): StoredOperation | ReplayConflictResult | undefined {
  if (!operationId) return undefined;
  const row = prepared(
    db,
    "SELECT knowledge_id, after_json, changed_fields_json FROM knowledge_audit WHERE id = ?",
  ).get(operationId) as { knowledge_id: string; after_json: string; changed_fields_json: string } | undefined;
  if (!row) return undefined;
  if (row.knowledge_id === knowledgeId) {
    const { after, changedFields } = readFields("knowledge_audit", row, ["after", "changedFields"]).values;
    if (!after || !changedFields) {
      return { outcome: "idempotency_conflict", cause: "unconfirmed", reason: REASON_ZH.knowledgeKeyUnreadable };
    }
    const stored: StoredOperation = { after: withKnowledgeDefaults(after as KnowledgeSnapshot), changedFields };
    if (asked(stored)) return stored;
  }
  return { outcome: "idempotency_conflict", reason: REASON_ZH.knowledgeKeyOfAnotherWrite };
}
