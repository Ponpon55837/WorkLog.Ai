import {
  AGENT_ANSWER_CHARACTERS,
  answerFrameLength,
  fitAnswer,
  fittedBudget,
  KEYSET_CURSOR_SHAPES,
  WIDEST_INTEGER,
  widestCompleteness,
  type AgentSessionDecision,
  type Completeness,
  type DecisionFollowUp,
  type DecisionFollowUpCounts,
  type DecisionFollowUpPart,
  type ListedSessionDecision,
  type SessionDecisionListFrame,
} from "@work-intelligence/core";
import { AGENT_DECISIONS_PAGE_LIMIT, type mcpListDecisionsInputSchema } from "@work-intelligence/schema";
import { truncateAtCodeUnitLimit } from "@work-intelligence/shared";
import type { AgentStore } from "@work-intelligence/storage";
import type { z } from "zod";
import { TEXT_ROW } from "./answer-rows.js";

const DECISION_TEXT_LENGTH = 4_000;
/** Enough to know the item by; its `itemId` leads to the whole text. */
const LEFT_TEXT_LENGTH = 300;
const WIDEST_COUNTS: DecisionFollowUpCounts = {
  open: WIDEST_INTEGER,
  unknown: WIDEST_INTEGER,
  done: WIDEST_INTEGER,
  doneSelfReported: WIDEST_INTEGER,
  not_needed: WIDEST_INTEGER,
  rule: WIDEST_INTEGER,
  unreadable: WIDEST_INTEGER,
};

/** The state, and only the parts that may still need work: what became of the others is in their Session. */
function agentFollowUp({ parts, ...state }: DecisionFollowUp): NonNullable<AgentSessionDecision["followUp"]> {
  const left = parts.flatMap((part): DecisionFollowUpPart[] =>
    part.state === "open" || part.state === "unknown"
      ? [{ ...part, ...(part.text ? { text: truncateAtCodeUnitLimit(part.text, LEFT_TEXT_LENGTH).text } : {}) }]
      : [],
  );
  return { ...state, ...(left.length > 0 ? { left } : {}) };
}

/** @internal test-only: exported for the test that holds it to the lightest decision `limit` is derived from. */
export function agentSessionDecision(decision: ListedSessionDecision, projectAtTop: boolean): AgentSessionDecision {
  const text = truncateAtCodeUnitLimit(decision.text, DECISION_TEXT_LENGTH);
  return {
    id: decision.id,
    text: text.text,
    ...(text.truncated ? { textTruncated: true as const } : {}),
    origin: decision.origin,
    reviewStatus: decision.reviewStatus,
    sessionId: decision.sessionId,
    sessionTitle: decision.sessionTitle ?? "",
    completedAt: decision.sessionCompletedAt ?? "",
    sessionOpenItemCount: decision.sessionOpenItemCount,
    ...(decision.followUp ? { followUp: agentFollowUp(decision.followUp) } : {}),
    ...(projectAtTop ? {} : { projectId: decision.projectId, projectName: decision.projectName }),
  };
}

function decisionsAnswer<Item>(frame: SessionDecisionListFrame, items: Item[], completeness: Completeness) {
  const { project, total, unspecifiedOriginCount, followUpCounts, warnings } = frame;
  return {
    outcome: "session_decisions" as const,
    ...(project ? { project } : {}),
    ...(total === undefined ? {} : { total }),
    ...(unspecifiedOriginCount === undefined ? {} : { unspecifiedOriginCount }),
    ...(followUpCounts ? { followUpCounts } : {}),
    items,
    completeness,
    ...(warnings ? { warnings } : {}),
  };
}

/** The answer of `work_list_decisions`, each page filled up to the answer's size. */
export function listDecisions(store: AgentStore, input: z.output<typeof mcpListDecisionsInputSchema>) {
  const projectAtTop = input.projectRoot !== undefined || input.projectId !== undefined;
  const frame = (shown: SessionDecisionListFrame) =>
    answerFrameLength(decisionsAnswer(shown, [], widestCompleteness(KEYSET_CURSOR_SHAPES.decisionsByCompleted)));
  const { budget, row } = fittedBudget({
    capacity: AGENT_ANSWER_CHARACTERS,
    frame,
    // Only the first page has the counts; their widest is reserved on every page, so a row has the same room on each.
    rowFrame: (shown) =>
      frame({
        ...shown,
        total: WIDEST_INTEGER,
        unspecifiedOriginCount: WIDEST_INTEGER,
        followUpCounts: WIDEST_COUNTS,
      }),
    row: (decision: ListedSessionDecision) => agentSessionDecision(decision, projectAtTop),
    form: TEXT_ROW,
  });
  const result = store.listSessionDecisionsForAgent({
    ...input,
    limit: input.limit ?? AGENT_DECISIONS_PAGE_LIMIT,
    budget,
  });
  if (result.outcome !== "session_decisions") return result;
  return fitAnswer(decisionsAnswer(result, result.items.map(row), result.completeness), ["items"]);
}
