import type {
  GraphNode,
  GraphPathResult,
  GraphPathStep,
  GraphQueryResult,
  GraphResult,
  ReportVerificationStatus,
} from "@work-intelligence/core";
import { recordedState } from "@work-intelligence/storage";

/** An Agent reads the status a Session was recorded with, marked where a screen says `partial`: a pass with gaps. */
type AgentGraphNode = Omit<GraphNode, "metadata"> & {
  metadata: Omit<GraphNode["metadata"], "verification"> & {
    verification?: ReportVerificationStatus;
    partiallyVerified?: true;
  };
};
type AgentGraphStep = Omit<GraphPathStep, "from" | "to"> & { from: AgentGraphNode; to: AgentGraphNode };
export type AgentGraph =
  Exclude<GraphQueryResult, GraphResult> | (Omit<GraphResult, "nodes"> & { nodes: AgentGraphNode[] });
export type AgentGraphPath =
  | Exclude<GraphPathResult, { outcome: "graph_path" }>
  | (Omit<Extract<GraphPathResult, { outcome: "graph_path" }>, "steps"> & { steps: AgentGraphStep[] });

function agentNode(node: GraphNode): AgentGraphNode {
  const { verification, ...metadata } = node.metadata;
  if (!verification) return { ...node, metadata };
  const { verificationStatus, ...mark } = recordedState(verification);
  return { ...node, metadata: { ...metadata, verification: verificationStatus, ...mark } };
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
