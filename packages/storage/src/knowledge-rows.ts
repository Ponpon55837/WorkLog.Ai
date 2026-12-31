import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { decode } from "@work-intelligence/core";
import type {
  KnowledgeAuditAction,
  KnowledgeConventionActor,
  KnowledgeConventionPutBack,
  KnowledgeRecord,
  UnreadableMark,
} from "@work-intelligence/core";
import { prepared } from "./prepared-statements.js";
import { knowledgeColumns, type KnowledgeRow } from "./session-record-codecs.js";
import { CELLS } from "./stored-cells.js";
import { redactStoredCopy } from "./stored-json-shapes.js";
import { keptCopy } from "./stored-value-limits.js";
import { unreadableMark } from "./unreadable-cells.js";

const KNOWLEDGE_CELLS = {
  tags: "tags_json",
  references: "references_json",
  appliesTo: "applies_to_json",
  conventionWithdrawal: "convention_withdrawal_json",
} as const satisfies Partial<Record<keyof KnowledgeRecord, keyof typeof CELLS.knowledge>>;

type KnowledgeCells = Readonly<Partial<Record<(typeof KNOWLEDGE_CELLS)[keyof typeof KNOWLEDGE_CELLS], string | null>>>;

/** The fields of a stored record nobody can read, each with its text. */
export type UnreadableKnowledge = Readonly<Partial<Record<keyof typeof KNOWLEDGE_CELLS, UnreadableMark>>>;

export interface KnowledgeAuditInput {
  /** The Agent verdict behind the change (`agent-verdicts.ts`); a new ID otherwise. */
  id?: string;
  knowledge: KnowledgeRecord;
  before?: KnowledgeRecord;
  action: KnowledgeAuditAction;
  changedFields: string[];
  occurredAt: string;
  /** What nobody could read of the record before the change; without it, what nobody can read after it. */
  unreadableBefore?: UnreadableKnowledge;
  /** Who wrote the text of `knowledge`; none for a change that writes none. */
  writer?: KnowledgeConventionActor;
  conventionPutBack?: KnowledgeConventionPutBack;
}

/** A record as an audit row keeps it: without what each read works out from its source and its other reports. */
export function storedSnapshot(knowledge: KnowledgeRecord): KnowledgeRecord {
  const stored = { ...knowledge };
  delete stored.sourceState;
  if (stored.review?.reason === "source_voided") delete stored.review;
  if (stored.review?.sessionIds) {
    stored.review = { ...stored.review };
    delete stored.review.sessionIds;
  }
  return stored;
}

export function unreadableKnowledge(row: KnowledgeCells): UnreadableKnowledge {
  return Object.fromEntries(
    Object.entries(KNOWLEDGE_CELLS).flatMap(([field, column]) => {
      const read = decode<unknown>(CELLS.knowledge[column], row[column]);
      return read.kind === "unreadable" ? [[field, unreadableMark(read.text)] as const] : [];
    }),
  );
}

/** Asked after the change is stored. A field nobody can read is kept as its text, never as an empty one. */
export function insertKnowledgeAuditRow(db: DatabaseSync, input: KnowledgeAuditInput): string {
  const row = prepared(db, `SELECT ${Object.values(KNOWLEDGE_CELLS).join(", ")} FROM knowledge WHERE id = ?`).get(
    input.knowledge.id,
  ) as KnowledgeCells | undefined;
  const unreadable = row ? unreadableKnowledge(row) : {};
  const audit = {
    id: input.id ?? randomUUID(),
    knowledgeId: input.knowledge.id,
    projectId: input.knowledge.projectId,
    action: input.action,
    ...(input.before ? { before: { ...storedSnapshot(input.before), ...(input.unreadableBefore ?? unreadable) } } : {}),
    after: {
      ...storedSnapshot(input.knowledge),
      ...unreadable,
      ...(input.writer ? { writer: input.writer } : {}),
      ...(input.conventionPutBack ? { conventionPutBack: input.conventionPutBack } : {}),
    },
    changedFields: [...new Set(input.changedFields)],
    occurredAt: input.occurredAt,
  };
  prepared(
    db,
    `INSERT INTO knowledge_audit (
       id, knowledge_id, project_id, action, before_json, after_json,
       changed_fields_json, occurred_at, sequence
     ) VALUES (
       @id, @knowledgeId, @projectId, @action, @before, @after,
       @changedFields, @occurredAt,
       COALESCE((SELECT MAX(sequence) FROM knowledge_audit WHERE knowledge_id = @knowledgeId), 0) + 1
     )`,
  ).run({
    id: audit.id,
    knowledgeId: audit.knowledgeId,
    projectId: audit.projectId,
    action: audit.action,
    // Each snapshot of the record is one stored field, so it is masked as one document, as export reads it; its parts
    // were masked field by field already.
    before: audit.before
      ? JSON.stringify(keptCopy(redactStoredCopy("knowledge_audit", "before_json", audit.before).value))
      : null,
    after: JSON.stringify(keptCopy(redactStoredCopy("knowledge_audit", "after_json", audit.after).value)),
    changedFields: JSON.stringify(audit.changedFields),
    occurredAt: audit.occurredAt,
  });
  return audit.id;
}

export function knowledgeRowById(db: DatabaseSync, knowledgeId: string): KnowledgeRow | undefined {
  return prepared(
    db,
    `SELECT ${knowledgeColumns("k")}, p.name AS project_name FROM knowledge k JOIN projects p ON p.id = k.project_id
       WHERE k.id = ?`,
  ).get(knowledgeId) as KnowledgeRow | undefined;
}
