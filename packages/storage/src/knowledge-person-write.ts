import type { DatabaseSync } from "node:sqlite";
import { isDeepStrictEqual } from "node:util";
import {
  KNOWLEDGE_CONTENT_FIELDS,
  type KnowledgeContent,
  type KnowledgeContentField,
  type KnowledgePersonWrite,
  type KnowledgeRecord,
  type KnowledgeVersionConflictResult,
  type ReplayConflictResult,
  type UpdateKnowledgeInput,
} from "@work-intelligence/core";
import { prepared } from "./prepared-statements.js";
import { REASON_ZH } from "./result-reason-text.js";
import { withKnowledgeDefaults } from "./session-record-codecs.js";

/** What the audit row of an operation says it stored. */
export interface StoredOperation {
  after: KnowledgeRecord;
  changedFields: readonly string[];
}

/**
 * What an update rests on. A confirmation or a change of status judges the record, so everything a person reads of it
 * counts; an edit rests on the fields it writes over.
 */
export function basisOf(input: UpdateKnowledgeInput): readonly KnowledgeContentField[] {
  if (input.confirm || input.status !== undefined) return KNOWLEDGE_CONTENT_FIELDS;
  return KNOWLEDGE_CONTENT_FIELDS.filter((field) => input[field] !== undefined);
}

export function sameContent(
  one: KnowledgeContent,
  other: KnowledgeContent,
  fields: readonly KnowledgeContentField[] = KNOWLEDGE_CONTENT_FIELDS,
): boolean {
  return fields.every((field) => isDeepStrictEqual(one[field], other[field]));
}

/**
 * In the caller's write transaction: why a person's write is not to be stored, or `undefined` when it is. The content
 * is compared and not `change_seq`, which also moves for a report, a mark or a source voided: a person who read the
 * same words would be refused.
 */
export function staleWrite(
  current: KnowledgeRecord,
  { basedOn }: KnowledgePersonWrite,
  fields?: readonly KnowledgeContentField[],
): KnowledgeVersionConflictResult | undefined {
  if (!basedOn || sameContent(basedOn, current, fields)) return undefined;
  return { outcome: "version_conflict", reason: REASON_ZH.knowledgeChangedSinceRead, knowledge: current };
}

/**
 * What the operation of this key stored, which is its audit row: "stored" when it was this write of this record,
 * a refusal when the key stands for another, `undefined` when it is new.
 */
export function sentBefore(
  db: DatabaseSync,
  knowledgeId: string,
  { operationId }: KnowledgePersonWrite,
  asked: (stored: StoredOperation) => boolean,
): "stored" | ReplayConflictResult | undefined {
  if (!operationId) return undefined;
  const row = prepared(
    db,
    "SELECT knowledge_id, after_json, changed_fields_json FROM knowledge_audit WHERE id = ?",
  ).get(operationId) as { knowledge_id: string; after_json: string; changed_fields_json: string } | undefined;
  if (!row) return undefined;
  const stored = {
    after: withKnowledgeDefaults(JSON.parse(row.after_json) as KnowledgeRecord),
    changedFields: JSON.parse(row.changed_fields_json) as string[],
  };
  if (row.knowledge_id === knowledgeId && asked(stored)) return "stored";
  return { outcome: "idempotency_conflict", reason: REASON_ZH.knowledgeKeyOfAnotherWrite };
}
