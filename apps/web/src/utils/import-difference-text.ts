import type { ImportDifferenceField, ImportDifferenceRow } from "@work-intelligence/core";
import { translatedRecord } from "../i18n";
import { formatDate } from "./format";
import {
  attachedKindLabel,
  decisionOriginLabel,
  decisionOrigins,
  knowledgeKindLabels,
  knowledgeStatusLabels,
  outstandingItemStatusLabels,
} from "./labels";
import { ownEntry } from "./own-entry";
import { executionStatusVisual, verificationVisual } from "./status";

type Words = Readonly<Record<string, string>>;
type Reader = (value: string) => string;

const candidateStatusLabels = translatedRecord({
  proposed: "status.awaitingReview",
  accepted: "status.accepted",
  rejected: "common.rejected",
});
const decisionReviewLabels = translatedRecord({
  pending: "session.decisionPending",
  confirmed: "common.confirmed",
  rejected: "status.decisionOverturned",
  promoted: "session.turnedIntoKnowledge",
});
const reviewerLabels = translatedRecord({ user: "importDifferences.reviewedByYou", agent: "labels.agent" });
const linkKindLabels = translatedRecord({ continues: "labels.continues", related: "labels.related" });
const diagramKindLabels = translatedRecord({
  mermaid: "importDifferences.diagramMermaid",
  architecture: "importDifferences.diagramArchitecture",
});
const leftLabels = translatedRecord({
  unsaid: "importDifferences.leftUnsaid",
  nothing_left: "importDifferences.leftNothing",
  rule: "importDifferences.leftRule",
});
const goneLabels = translatedRecord({ voided: "session.voidedLabel", removed: "importDifferences.linkRemoved" });

const inWords =
  (words: Words): Reader =>
  (code) =>
    ownEntry(words, code, code);

/** The API writes each code on a line of its own, before what a person or an Agent wrote. */
const leading =
  (...readers: Reader[]): Reader =>
  (value) =>
    value
      .split("\n")
      .map((line, index) => readers[index]?.(line) ?? line)
      .join("\n");

/** The API writes each code after a tab, behind the line it is about. */
const trailing =
  (...tables: Words[]): Reader =>
  (value) =>
    value.replace(/\t([a-z_]+)(?=(?:\t[a-z_]+)*$)/gm, (written, code: string) => {
      const word = tables.map((words) => ownEntry(words, code, "")).find((each) => each !== "");
      return word === undefined ? written : ` · ${word}`;
    });

const verificationText: Reader = (code) => verificationVisual(code).label;

const FIELD_READERS: Partial<Record<ImportDifferenceField, Reader>> = {
  started_at: formatDate,
  completed_at: formatDate,
  void_state: leading(inWords(goneLabels)),
  verification: leading(verificationText),
};

const TABLE_READERS: Partial<Record<ImportDifferenceRow["table"], Partial<Record<ImportDifferenceField, Reader>>>> = {
  sessions: {
    status: () => executionStatusVisual.label,
    decisions: trailing(decisionOrigins, decisionReviewLabels, reviewerLabels, leftLabels),
    open_items: trailing(outstandingItemStatusLabels),
    diagrams: trailing(goneLabels),
  },
  evidence: { kind: attachedKindLabel },
  session_links: { kind: inWords(linkKindLabels) },
  knowledge: { kind: inWords(knowledgeKindLabels), status: inWords(knowledgeStatusLabels) },
  knowledge_candidates: {
    kind: inWords(knowledgeKindLabels),
    status: inWords(candidateStatusLabels),
    review: leading(inWords(reviewerLabels)),
  },
  session_decisions: {
    kind: decisionOriginLabel,
    review: leading(inWords(decisionReviewLabels), inWords(reviewerLabels)),
    open_items: trailing(leftLabels),
  },
  session_diagrams: { kind: inWords(diagramKindLabels) },
  outstanding_items: { status: inWords(outstandingItemStatusLabels) },
};

/** One copy of a field as the page words it; what a person or an Agent wrote stays as it is stored. */
export function differenceText(
  table: ImportDifferenceRow["table"],
  field: ImportDifferenceField,
  value: string | null,
): string | null {
  if (!value) return value;
  const read = TABLE_READERS[table]?.[field] ?? FIELD_READERS[field];
  return read ? read(value) : value;
}
