import {
  KNOWLEDGE_STATUSES,
  KNOWLEDGE_VERDICT_REFUSALS,
  KNOWLEDGE_WARNING_CODES,
  type KnowledgeVerdictRefusedResult,
} from "@work-intelligence/core";
import type { AgentStore } from "@work-intelligence/storage";
import {
  KEY_CONFLICT,
  NOT_FOUND,
  REDACTIONS,
  SERVER,
  SKIPPED,
  answerBounds,
  keyConflictReceipt,
  notFoundReceipt,
  putRedactions,
  putServer,
  skippedReceipt,
  storedInstant,
  type ReceiptSurroundings,
  codeOnly,
  codeReceipt,
} from "./receipt-blocks.js";
import {
  BOOL,
  TRUE,
  COUNT,
  ID,
  INSTANT,
  Receipt,
  UNKNOWN_CODE,
  count,
  oneOf,
  subsetOf,
  within,
  type Leaf,
  type Shape,
  everyCode,
} from "./receipt-shape.js";
import { KNOWLEDGE_WRITE_NOTES, putReplaced } from "./write-notes.js";

// The receipts of the operations that write one item of a Session or a project: evidence, a diagram, a Knowledge item.
// Each says which item, its state and its times. Evidence and diagrams are read with work_get_session, Knowledge with
// work_get_knowledge_history.

type VoidEvidenceResult = ReturnType<AgentStore["setEvidenceVoid"]>;
type AttachEvidenceResult = ReturnType<AgentStore["attachEvidence"]>;
type AttachDiagramResult = ReturnType<AgentStore["attachDiagram"]>;
type RecordKnowledgeResult = ReturnType<AgentStore["recordKnowledge"]>;
type UpdateKnowledgeResult = ReturnType<AgentStore["updateKnowledge"]>;
type WrittenKnowledge =
  | Extract<RecordKnowledgeResult, { outcome: "knowledge_recorded" }>
  | Extract<UpdateKnowledgeResult, { outcome: "knowledge_updated" }>;
type EvidenceRecord = Extract<AttachEvidenceResult, { outcome: "evidence_attached" }>["evidence"];

const TOO_WIDE = oneOf("too_wide");

const EVIDENCE = { id: ID, idOmitted: TOO_WIDE, capturedAt: INSTANT, voidedAt: INSTANT } as const satisfies Shape;

const evidenceShape = <Outcome extends string>(outcome: Outcome) => ({
  outcome: oneOf(outcome),
  duplicate: BOOL,
  evidence: EVIDENCE,
  redactions: REDACTIONS,
  server: SERVER,
});

const VOID_EVIDENCE_SHAPES = {
  evidence_void_updated: evidenceShape("evidence_void_updated"),
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<VoidEvidenceResult["outcome"], Shape>;

const ATTACH_EVIDENCE_SHAPES = {
  evidence_attached: evidenceShape("evidence_attached"),
  evidence_voided: { outcome: oneOf("evidence_voided"), evidence: EVIDENCE, server: SERVER },
  idempotency_conflict: codeOnly("idempotency_conflict"),
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<AttachEvidenceResult["outcome"], Shape>;

function putEvidence(
  receipt: Pick<Receipt<{ readonly evidence: typeof EVIDENCE }>, "put">,
  evidence: EvidenceRecord,
): void {
  const id = within(evidence.id, ID);
  receipt.put("evidence.id", id);
  if (!id) receipt.put("evidence.idOmitted", "too_wide");
  receipt.put("evidence.capturedAt", storedInstant(evidence.capturedAt));
  if (evidence.voided) receipt.put("evidence.voidedAt", storedInstant(evidence.voided.at) ?? UNKNOWN_CODE);
}

/** The evidence's void state now (`evidence.voidedAt`). */
export function toEvidenceVoidReceipt(
  result: VoidEvidenceResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  const receipt = new Receipt(VOID_EVIDENCE_SHAPES.evidence_void_updated);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putEvidence(receipt, result.evidence);
  putRedactions(receipt, result.redactions);
  putServer(receipt, around.server);
  return receipt.value;
}

export function toEvidenceReceipt(result: AttachEvidenceResult, around: ReceiptSurroundings): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "idempotency_conflict") return codeReceipt(result.outcome, around);
  if (result.outcome === "evidence_voided") {
    const receipt = new Receipt(ATTACH_EVIDENCE_SHAPES.evidence_voided);
    receipt.put("outcome", result.outcome);
    putEvidence(receipt, result.evidence);
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(ATTACH_EVIDENCE_SHAPES.evidence_attached);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putEvidence(receipt, result.evidence);
  putRedactions(receipt, result.redactions);
  putServer(receipt, around.server);
  return receipt.value;
}

const DIAGRAM = { id: ID, idOmitted: TOO_WIDE, createdAt: INSTANT, voidedAt: INSTANT } as const satisfies Shape;

const DIAGRAM_SHAPES = {
  diagram_attached: {
    outcome: oneOf("diagram_attached"),
    duplicate: BOOL,
    diagram: DIAGRAM,
    redactions: REDACTIONS,
    server: SERVER,
  },
  diagram_voided: { outcome: oneOf("diagram_voided"), diagram: DIAGRAM, server: SERVER },
  idempotency_conflict: { outcome: oneOf("idempotency_conflict"), server: SERVER },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<AttachDiagramResult["outcome"], Shape>;

function putDiagram(
  receipt: Pick<Receipt<{ readonly diagram: typeof DIAGRAM }>, "put">,
  diagram: Extract<AttachDiagramResult, { outcome: "diagram_attached" }>["diagram"],
): void {
  const id = within(diagram.id, ID);
  receipt.put("diagram.id", id);
  if (!id) receipt.put("diagram.idOmitted", "too_wide");
  receipt.put("diagram.createdAt", storedInstant(diagram.createdAt));
  if (diagram.voided) receipt.put("diagram.voidedAt", storedInstant(diagram.voided.at) ?? UNKNOWN_CODE);
}

export function toDiagramReceipt(result: AttachDiagramResult, around: ReceiptSurroundings): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "idempotency_conflict") {
    const receipt = new Receipt(DIAGRAM_SHAPES.idempotency_conflict);
    receipt.put("outcome", result.outcome);
    putServer(receipt, around.server);
    return receipt.value;
  }
  if (result.outcome === "diagram_voided") {
    const receipt = new Receipt(DIAGRAM_SHAPES.diagram_voided);
    receipt.put("outcome", result.outcome);
    putDiagram(receipt, result.diagram);
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(DIAGRAM_SHAPES.diagram_attached);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  putDiagram(receipt, result.diagram);
  putRedactions(receipt, result.redactions);
  putServer(receipt, around.server);
  return receipt.value;
}

/** A share is rounded to three decimals (`appliesToBreadthOf`), so its widest text is `0.123`. */
const SHARE: Leaf = { width: 5 };

/** What a written Knowledge item answers with, whichever operation wrote it. */
const WRITTEN_KNOWLEDGE = {
  knowledge: {
    id: ID,
    idOmitted: TOO_WIDE,
    status: oneOf(...KNOWLEDGE_STATUSES),
    createdAt: INSTANT,
    updatedAt: INSTANT,
    lastConfirmedAt: INSTANT,
    forked: TRUE,
  },
  warnings: subsetOf(...KNOWLEDGE_WARNING_CODES),
  appliesToBreadth: { share: SHARE, sessions: COUNT, windowLimit: COUNT, unreadable: COUNT, broad: BOOL },
  redactions: REDACTIONS,
  server: SERVER,
} as const satisfies Shape;

const VERDICT_REFUSED = {
  outcome: oneOf("rejected"),
  reason: oneOf(...KNOWLEDGE_VERDICT_REFUSALS),
  knowledgeId: ID,
  fix: { width: 400 },
  server: SERVER,
} as const satisfies Shape;

function verdictRefusedReceipt(result: KnowledgeVerdictRefusedResult, around: ReceiptSurroundings) {
  const receipt = new Receipt(VERDICT_REFUSED);
  receipt.put("outcome", result.outcome);
  receipt.put("reason", result.reason);
  receipt.put("knowledgeId", within(result.knowledgeId, ID));
  receipt.put("fix", result.fix);
  putServer(receipt, around.server);
  return receipt.value;
}

const RECORD_KNOWLEDGE_SHAPES = {
  rejected: VERDICT_REFUSED,
  knowledge_recorded: { outcome: oneOf("knowledge_recorded"), duplicate: BOOL, ...WRITTEN_KNOWLEDGE },
  idempotency_conflict: KEY_CONFLICT,
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<RecordKnowledgeResult["outcome"], Shape>;

const UPDATE_KNOWLEDGE_SHAPES = {
  knowledge_updated: { outcome: oneOf("knowledge_updated"), ...KNOWLEDGE_WRITE_NOTES, ...WRITTEN_KNOWLEDGE },
  rejected: {
    outcome: oneOf("rejected"),
    reason: oneOf(
      ...everyCode<Extract<UpdateKnowledgeResult, { outcome: "rejected" }>["reason"]>({
        superseded_by_active: true,
        review_needed: true,
        read_again: true,
        person_only: true,
        overturned_by_person: true,
      }),
    ),
    successorId: ID,
    successorIdOmitted: TOO_WIDE,
    knowledgeId: ID,
    fix: VERDICT_REFUSED.fix,
    server: SERVER,
  },
  not_found: NOT_FOUND,
  skipped: SKIPPED,
} as const satisfies Record<UpdateKnowledgeResult["outcome"], Shape>;

function putWrittenKnowledge(
  receipt: Pick<Receipt<typeof WRITTEN_KNOWLEDGE>, "put">,
  result: WrittenKnowledge,
  unknownSupersedes: boolean,
  around: ReceiptSurroundings,
): void {
  const { knowledge, appliesToBreadth: breadth } = result;
  const id = within(knowledge.id, ID);
  receipt.put("knowledge.id", id);
  if (!id) receipt.put("knowledge.idOmitted", "too_wide");
  receipt.put("knowledge.status", knowledge.status);
  receipt.put("knowledge.createdAt", storedInstant(knowledge.createdAt));
  receipt.put("knowledge.updatedAt", storedInstant(knowledge.updatedAt));
  receipt.put("knowledge.lastConfirmedAt", storedInstant(knowledge.lastConfirmedAt));
  if (knowledge.forkedWith) receipt.put("knowledge.forked", true);
  const said = new Set(result.warningCodes);
  const warnings = KNOWLEDGE_WARNING_CODES.filter((code) =>
    code === "supersedes_not_found" ? unknownSupersedes : said.has(code),
  );
  if (warnings.length > 0) receipt.put("warnings", warnings);
  if (breadth) {
    receipt.put("appliesToBreadth.share", breadth.share);
    receipt.put("appliesToBreadth.sessions", count(breadth.sessions));
    receipt.put("appliesToBreadth.windowLimit", count(breadth.windowLimit));
    if (breadth.unreadable) receipt.put("appliesToBreadth.unreadable", count(breadth.unreadable));
    receipt.put("appliesToBreadth.broad", breadth.broad);
  }
  putRedactions(receipt, result.redactions);
  putServer(receipt, around.server);
}

export function toKnowledgeRecordReceipt(
  input: { supersedesId?: string },
  result: RecordKnowledgeResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "idempotency_conflict") return keyConflictReceipt(result, around);
  if (result.outcome === "rejected") return verdictRefusedReceipt(result, around);
  const receipt = new Receipt(RECORD_KNOWLEDGE_SHAPES.knowledge_recorded);
  receipt.put("outcome", result.outcome);
  receipt.put("duplicate", result.duplicate);
  // Read off the stored item, not off the store's warning, so the request sent again says it too.
  const unknownSupersedes = input.supersedesId !== undefined && result.knowledge.supersedesId === undefined;
  putWrittenKnowledge(receipt, result, unknownSupersedes, around);
  return receipt.value;
}

export function toKnowledgeUpdateReceipt(
  result: UpdateKnowledgeResult,
  around: ReceiptSurroundings,
): Record<string, unknown> {
  if (result.outcome === "not_found") return notFoundReceipt(around);
  if (result.outcome === "skipped") return skippedReceipt(result, around);
  if (result.outcome === "rejected") {
    if ("fix" in result) return verdictRefusedReceipt(result, around);
    const receipt = new Receipt(UPDATE_KNOWLEDGE_SHAPES.rejected);
    const successorId = within(result.successorId, ID);
    receipt.put("outcome", result.outcome);
    receipt.put("reason", result.reason);
    receipt.put("successorId", successorId);
    if (!successorId) receipt.put("successorIdOmitted", "too_wide");
    putServer(receipt, around.server);
    return receipt.value;
  }
  const receipt = new Receipt(UPDATE_KNOWLEDGE_SHAPES.knowledge_updated);
  receipt.put("outcome", result.outcome);
  putReplaced(receipt, result);
  putWrittenKnowledge(receipt, result, false, around);
  return receipt.value;
}

/**
 * The widest answer of each outcome in either channel: the largest is within AGENT_ANSWER_CHARACTERS.
 *
 * @internal test-only
 */
export const ITEM_RECEIPT_BOUNDS = {
  work_void_evidence: answerBounds(VOID_EVIDENCE_SHAPES),
  work_attach_evidence: answerBounds(ATTACH_EVIDENCE_SHAPES),
  work_attach_diagram: answerBounds(DIAGRAM_SHAPES),
  work_record_knowledge: answerBounds(RECORD_KNOWLEDGE_SHAPES),
  work_update_knowledge: answerBounds(UPDATE_KNOWLEDGE_SHAPES),
};
