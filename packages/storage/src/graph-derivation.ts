import type { GraphEdge, GraphNode } from "@work-intelligence/core";
import { BROAD_FILE_COUNT } from "./projector/session-paths.js";
import { fileNodeId } from "./query/graph-files.js";

/** Sessions listing more files are likely a polluted worktree and say nothing about co-change. */
const CO_CHANGE_FILE_LIMIT = BROAD_FILE_COUNT;
/** In how many Sessions two files must have changed together, unless a drawn graph asks for another number. */
export const DEFAULT_CO_CHANGE_SESSIONS = 3;
/** How many derived edges a drawn graph shows. A path search takes each one it meets. */
export const MAX_DERIVED_EDGES = 300;

export interface CoChangeSession {
  projectId: string;
  changedFiles: readonly string[];
}

export function coChangedEdges(
  sessions: readonly CoChangeSession[],
  fileNodeIds: ReadonlySet<string>,
  minSessions: number,
  limit = Infinity,
): GraphEdge[] {
  const pairs = new Map<string, { from: string; to: string; count: number }>();
  for (const session of sessions) {
    if (session.changedFiles.length > CO_CHANGE_FILE_LIMIT) {
      continue;
    }
    const files = [...new Set(session.changedFiles)]
      .map((file) => fileNodeId(session.projectId, file))
      .filter((id) => fileNodeIds.has(id))
      .sort();
    for (let left = 0; left < files.length; left += 1) {
      for (let right = left + 1; right < files.length; right += 1) {
        const key = `${files[left]}\u0000${files[right]}`;
        const pair = pairs.get(key);
        if (pair) {
          pair.count += 1;
        } else {
          pairs.set(key, { from: files[left]!, to: files[right]!, count: 1 });
        }
      }
    }
  }
  return [...pairs.values()]
    .filter((pair) => pair.count >= minSessions)
    .sort((left, right) => right.count - left.count || left.from.localeCompare(right.from))
    .slice(0, limit)
    .map((pair) => coChangedEdge(pair.from, pair.to, pair.count));
}

/** The edge of two file nodes that `count` Sessions changed together, whichever of them comes first. */
export function coChangedEdge(a: string, b: string, count: number): GraphEdge {
  const [from, to] = a < b ? [a, b] : [b, a];
  return {
    id: `co-changed:${from}:${to}`,
    from,
    to,
    kind: "co_changed",
    provenance: "derived",
    reason: `${count} 筆 Session 同時修改了這兩個檔案`,
  };
}

export function stepReason(edge: GraphEdge, from: GraphNode, to: GraphNode): string {
  if (edge.reason) {
    return edge.reason;
  }
  const forward = edge.from === from.id;
  const [source, target] = forward ? [from, to] : [to, from];
  switch (edge.kind) {
    case "contains":
      return `專案「${source.label}」包含 Session「${target.label}」`;
    case "changed_file":
      return `Session「${source.label}」修改了 ${target.label}`;
    case "has_knowledge":
      return `Knowledge「${target.label}」記錄自「${source.label}」`;
    case "has_evidence":
      return `Session「${source.label}」附有 Evidence「${target.label}」`;
    case "session_link":
      return `Session「${source.label}」與「${target.label}」有記錄的關聯`;
    default:
      return `${source.label} 與 ${target.label} 相關`;
  }
}
