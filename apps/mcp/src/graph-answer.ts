import type {
  GraphNode,
  GraphPathResult,
  GraphPathStep,
  GraphQueryResult,
  GraphResult,
  ReportVerificationStatus,
  SessionSource,
  SessionVerificationFilter,
} from "@work-intelligence/core";
import type { SessionSources } from "@work-intelligence/storage";

/** An Agent reads the status a Session was recorded with; `partial` is a screen's name for a pass with gaps. */
type AgentGraphNode = Omit<GraphNode, "metadata"> & {
  metadata: Omit<GraphNode["metadata"], "verification"> & { verification?: ReportVerificationStatus };
  /** A Session node's: where it was made. */
  checkout?: SessionSource;
};
type AgentGraphStep = Omit<GraphPathStep, "from" | "to"> & { from: AgentGraphNode; to: AgentGraphNode };
export type AgentGraph =
  Exclude<GraphQueryResult, GraphResult> | (Omit<GraphResult, "nodes"> & { nodes: AgentGraphNode[] });
export type AgentGraphPath =
  | Exclude<GraphPathResult, { outcome: "graph_path" }>
  | (Omit<Extract<GraphPathResult, { outcome: "graph_path" }>, "steps"> & { steps: AgentGraphStep[] });

function recordedStatus(shown: SessionVerificationFilter): ReportVerificationStatus {
  return shown === "partial" ? "passed" : shown;
}

function sessionOf(node: GraphNode): string[] {
  return node.kind === "session" && node.sessionId !== undefined ? [node.sessionId] : [];
}

function agentNode(node: GraphNode, sources: ReturnType<SessionSources["of"]>): AgentGraphNode {
  const { verification, ...metadata } = node.metadata;
  const [checkout] = sessionOf(node).map((id) => sources.get(id)!);
  return {
    ...node,
    metadata: verification ? { ...metadata, verification: recordedStatus(verification) } : metadata,
    ...(checkout ? { checkout } : {}),
  };
}

export function agentGraph(result: GraphQueryResult, sources: SessionSources): AgentGraph {
  if (result.outcome !== "graph") return result;
  const known = sources.of(result.nodes.flatMap(sessionOf));
  return { ...result, nodes: result.nodes.map((node) => agentNode(node, known)) };
}

export function agentGraphPath(result: GraphPathResult, sources: SessionSources): AgentGraphPath {
  if (result.outcome !== "graph_path") return result;
  const known = sources.of(result.steps.flatMap(({ from, to }) => [...sessionOf(from), ...sessionOf(to)]));
  return {
    ...result,
    steps: result.steps.map((step) => ({ ...step, from: agentNode(step.from, known), to: agentNode(step.to, known) })),
  };
}
