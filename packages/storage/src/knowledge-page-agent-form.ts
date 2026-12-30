import type {
  KnowledgePageContextResult,
  KnowledgePageContextSession,
  KnowledgePageContextSessionReason,
  KnowledgePageContextSessionStub,
  KnowledgePageReviewContext,
} from "@work-intelligence/core";

export type PageSession = KnowledgePageContextSession | KnowledgePageContextSessionStub;

export function isOnlyNew(reasons: readonly KnowledgePageContextSessionReason[] | undefined): boolean {
  return reasons?.length === 1 && reasons[0] === "new";
}

/**
 * A Session of a page's context as the Agent is sent it: a new one is what the read lists, so that alone is no reason to
 * name. @internal test-only: exported for the test that holds the budget to this form.
 */
export function agentPageSession(session: PageSession): PageSession | Omit<PageSession, "reasons"> {
  if (!isOnlyNew(session.reasons)) return session;
  const { reasons: _reasons, ...rest } = session;
  return rest;
}

/**
 * What a Session takes of its budget B: `|sent(s)| - |label(s)|`, label the `checkout` every row carries. The budget
 * bounds what the rows say, so a longer worktree name lists no fewer: `sum |sent(s)| <= B + sum |label(s)|`.
 */
export function budgetedLength(session: PageSession | KnowledgePageReviewContext["unmappedSessions"][number]): number {
  const { checkout: _checkout, ...counted } = "reasons" in session ? agentPageSession(session) : session;
  return JSON.stringify(counted).length;
}

/** A page's context as the Agent is sent it. */
export function agentPageContext(result: KnowledgePageContextResult) {
  return "sessions" in result ? { ...result, sessions: result.sessions.map(agentPageSession) } : result;
}
