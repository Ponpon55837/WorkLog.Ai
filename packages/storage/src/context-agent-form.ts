import type {
  AgentContextResult,
  AgentContextSupplement,
  ContextResult,
  ContextSupplementIndicator,
  RelevantContext,
  WorkPosition,
} from "@work-intelligence/core";
import { withoutRepeatedUpdate } from "./digest.js";
import { withSource, type SessionSources } from "./session-source.js";

function agentSupplements(
  supplements: readonly ContextSupplementIndicator[],
  sources: SessionSources,
): AgentContextSupplement[] {
  const checkouts = sources.of(supplements.flatMap((item) => (item.type === "session" ? [item.id] : [])));
  return supplements.map((item) => (item.type === "session" ? { ...item, checkout: checkouts.get(item.id)! } : item));
}

function agentRelevant(relevant: RelevantContext, sources: SessionSources): AgentContextResult["relevant"] {
  const { supplements, ...rest } = relevant;
  return {
    ...rest,
    knowledge: relevant.knowledge.map(({ type: _type, ...hit }) => hit),
    sessions: sources.mark(
      relevant.sessions.map(({ type: _type, ...hit }) => hit),
      (hit) => hit.id,
    ),
    ...(supplements ? { supplements: agentSupplements(supplements, sources) } : {}),
  };
}

/**
 * A context as the Agent is sent it: with where the request stands and where each listed Session was made. The room
 * these take comes from what the answer said twice: the project's stored times and status, a digest's `updatedAt` equal
 * to its `completedAt`, and the `type` of the hits of a list that holds one type. The fit measures this form, so it is
 * a function of the context alone.
 */
export function agentContext(
  context: ContextResult,
  position: WorkPosition | undefined,
  sources: SessionSources,
): AgentContextResult {
  const { outcome, projectStatus, tracked, clock, project, relevant, recentSessions, ...rest } = context;
  return {
    outcome,
    ...(projectStatus ? { projectStatus } : {}),
    ...(tracked ? { tracked } : {}),
    clock,
    ...(project ? { project: { id: project.id, name: project.name, rootPath: project.rootPath } } : {}),
    ...(position ? { position } : {}),
    ...(relevant ? { relevant: agentRelevant(relevant, sources) } : {}),
    recentSessions: recentSessions.map((digest) => withSource(withoutRepeatedUpdate(digest))),
    ...rest,
  };
}
