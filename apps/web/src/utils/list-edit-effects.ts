import {
  listItemsOfText,
  normalizeDecisionText,
  pairRewordedItems,
  pairSameWords,
  rankBy,
  type NextStepStatus,
  type SessionDecisionRecord,
} from "@work-intelligence/core";

type KnownDecision = Pick<SessionDecisionRecord, "id" | "position" | "text" | "origin" | "retiredAt">;

/** Whether saving `text` puts a new decision where one the user made stood: the server knows a decision by its words. */
export function replacesUserDecision(text: string, known: readonly KnownDecision[]): boolean {
  const byWords = (decisions: readonly KnownDecision[]) =>
    decisions.map(({ id, position, text: words }) => ({ id, position, text: normalizeDecisionText(words) }));
  const texts = listItemsOfText(text).map(normalizeDecisionText);
  const live = known.filter(({ retiredAt }) => !retiredAt);
  const kept = pairSameWords(texts, byWords(live));
  const keptIds = new Set(kept.map((row) => row?.id));
  // Words the Session held before find their old decision again.
  const isNew = pairSameWords(
    texts.filter((_text, index) => !kept[index]),
    byWords(known.filter(({ retiredAt }) => retiredAt)),
  ).some((row) => !row);
  return isNew && live.some(({ id, origin }) => origin === "user_requested" && !keptIds.has(id));
}

/** Whether saving `text` closes an open next step as no longer needed: it left the list and no line reads as it reworded. */
export function closesOpenStep(
  text: string,
  steps: readonly string[],
  statuses: readonly NextStepStatus[] | undefined,
): boolean {
  const rows = steps.map((step, position) => ({
    id: String(position),
    position,
    text: step,
    open: statuses?.[position]?.status === "pending",
  }));
  const texts = listItemsOfText(text);
  const kept = pairSameWords(
    texts,
    rows,
    rankBy((row) => !row.open),
  );
  const gone = rows.filter((row) => row.open && !kept.includes(row));
  const added = texts.flatMap((line, index) => (kept[index] ? [] : [{ index, text: line }]));
  return pairRewordedItems(gone, added).length < gone.length;
}
