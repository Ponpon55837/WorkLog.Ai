// The page budget work_get_agent_review_context passes.
import { REVIEW_ROW } from "../../apps/mcp/src/answer-rows.js";
import {
  AGENT_ANSWER_CHARACTERS,
  answerFrameLength,
  fitRow,
  itemWeight,
  type AgentReviewContextQuery,
} from "../../packages/core/src/index.js";

/** The page budget work_get_agent_review_context passes. */
export const MCP_BUDGET: NonNullable<AgentReviewContextQuery["budget"]> = {
  capacity: AGENT_ANSWER_CHARACTERS,
  frame: (frame) => answerFrameLength(frame),
  weigh: itemWeight,
  fit: (item, room) => fitRow(item, room, REVIEW_ROW),
};
