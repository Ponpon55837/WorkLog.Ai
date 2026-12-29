import type {
  KnowledgePageContextResult,
  KnowledgePageContextSession,
  KnowledgePageContextSessionReason,
  KnowledgePageContextSessionStub,
} from "@work-intelligence/core";

export type PageSession = KnowledgePageContextSession | KnowledgePageContextSessionStub;

export function isOnlyNew(reasons: readonly KnowledgePageContextSessionReason[] | undefined): boolean {
  return reasons?.length === 1 && reasons[0] === "new";
}

/** A Session of a page's context as the Agent is sent it: a new one is what the read lists, so that alone is no reason to name. */
export function agentPageSession(session: PageSession): PageSession | Omit<PageSession, "reasons"> {
  if (!isOnlyNew(session.reasons)) return session;
  const { reasons: _reasons, ...rest } = session;
  return rest;
}

/** A page's context as the Agent is sent it; the budget of its Sessions counts this form. */
export function agentPageContext(result: KnowledgePageContextResult) {
  return "sessions" in result ? { ...result, sessions: result.sessions.map(agentPageSession) } : result;
}
