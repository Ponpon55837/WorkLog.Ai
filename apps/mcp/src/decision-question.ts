import { clipToJsonWidth, type DecisionQuestions, type WorkSessionRecord } from "@work-intelligence/core";
import { POSITION, type Leaf } from "./receipt-shape.js";

const AGAIN = "work_update_session_work_summary { sessionId, mode: patch, decisions, nextSteps }";

/** What a receipt asks, in full: an Agent acts on a question it reads, and a code left small models silent. */
export const DECISION_QUESTIONS = {
  originUnsaid: `Did the user ask for it? Then send it again as {text, origin:'user_requested', places}: ${AGAIN}.`,
  placesAllChanged: `Every place you listed is a file this work changed. Search the project for other places the decision covers and read them. If one still does otherwise, add it as a nextStep: ${AGAIN}. If none does, nothing more is needed.`,
} as const satisfies Partial<Record<keyof DecisionQuestions, string>>;
export type DecisionQuestionKey = keyof typeof DECISION_QUESTIONS;
export const DECISION_QUESTION_KEYS = Object.keys(DECISION_QUESTIONS) as DecisionQuestionKey[];

/** A decision asked about: its place and its first words, as stored, to know it by. */
export const ASKED_DECISION = { index: POSITION, text: { width: 72 } } as const satisfies Record<string, Leaf>;

/** The decisions under one question. */
export function askedDecisions(
  result: DecisionQuestions & { session: Pick<WorkSessionRecord, "workSummary"> },
  key: DecisionQuestionKey,
): Array<{ index: number; text: string }> {
  return (result[key] ?? []).map((index) => ({
    index,
    text: clipToJsonWidth(result.session.workSummary?.decisions[index] ?? "", ASKED_DECISION.text.width).text,
  }));
}
