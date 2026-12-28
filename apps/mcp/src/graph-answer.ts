import type {
  GraphNode,
  GraphPathResult,
  GraphPathStep,
  GraphQueryResult,
  GraphResult,
  ReportVerificationStatus,
  SessionVerificationFilter,
} from "@work-intelligence/core";

/** An Agent reads the status a Session was recorded with; `partial` is a screen's name for a pass with gaps. */
type AgentGraphNode = Omit<GraphNode, "metadata"> & {
  metadata: Omit<GraphNode["metadata"], "verification"> & { verification?: ReportVerificationStatus };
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

function agentNode(node: GraphNode): AgentGraphNode {
  const { verification, ...metadata } = node.metadata;
  return { ...node, metadata: verification ? { ...metadata, verification: recordedStatus(verification) } : metadata };
}

export function agentGraph(result: GraphQueryResult): AgentGraph {
  return result.outcome === "graph" ? { ...result, nodes: result.nodes.map(agentNode) } : result;
}

export function agentGraphPath(result: GraphPathResult): AgentGraphPath {
  if (result.outcome !== "graph_path") return result;
  return {
    ...result,
    steps: result.steps.map((step) => ({ ...step, from: agentNode(step.from), to: agentNode(step.to) })),
  };
}
