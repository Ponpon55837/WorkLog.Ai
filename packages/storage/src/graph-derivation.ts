import type { GraphEdge, GraphNode } from "@work-intelligence/core";
import type { DisplayLanguage } from "../../../scripts/entry/display-language.mjs";
import { BROAD_FILE_COUNT } from "./projector/session-paths.js";
import { fileNodeId } from "./query/graph-files.js";

/** Sessions listing more files are likely a polluted worktree and say nothing about co-change. */
const CO_CHANGE_FILE_LIMIT = BROAD_FILE_COUNT;
/** In how many Sessions two files must have changed together, unless a drawn graph asks for another number. */
export const DEFAULT_CO_CHANGE_SESSIONS = 3;
/** How many derived edges a drawn graph shows. A path search takes each one it meets. */
export const MAX_DERIVED_EDGES = 300;

/** How a path says what joins two of its nodes. */
const STEP_TEXT = {
  co_changed: {
    "zh-TW": (count: number) => `${count} 筆 Session 同時修改了這兩個檔案`,
    "en-US": (count: number) => `${count} ${count === 1 ? "Session" : "Sessions"} changed both files`,
  },
  contains: {
    "zh-TW": (project: string, session: string) => `專案「${project}」包含 Session「${session}」`,
    "en-US": (project: string, session: string) => `Project "${project}" contains Session "${session}"`,
  },
  changed_file: {
    "zh-TW": (session: string, file: string) => `Session「${session}」修改了 ${file}`,
    "en-US": (session: string, file: string) => `Session "${session}" changed ${file}`,
  },
  has_knowledge: {
    "zh-TW": (source: string, knowledge: string) => `Knowledge「${knowledge}」記錄自「${source}」`,
    "en-US": (source: string, knowledge: string) => `Knowledge "${knowledge}" was recorded from "${source}"`,
  },
  has_evidence: {
    "zh-TW": (session: string, evidence: string) => `Session「${session}」附有 Evidence「${evidence}」`,
    "en-US": (session: string, evidence: string) => `Session "${session}" has Evidence "${evidence}"`,
  },
  session_link: {
    "zh-TW": (session: string, other: string) => `Session「${session}」與「${other}」有記錄的關聯`,
    "en-US": (session: string, other: string) => `Session "${session}" has a recorded link with "${other}"`,
  },
  related: {
    "zh-TW": (source: string, target: string) => `${source} 與 ${target} 相關`,
    "en-US": (source: string, target: string) => `${source} is related to ${target}`,
  },
};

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
    .map((pair) => coChangedEdge(pair.from, pair.to, pair.count, "zh-TW"));
}

/** The edge of two file nodes that `count` Sessions changed together, whichever of them comes first. */
export function coChangedEdge(a: string, b: string, count: number, language: DisplayLanguage): GraphEdge {
  const [from, to] = a < b ? [a, b] : [b, a];
  return {
    id: `co-changed:${from}:${to}`,
    from,
    to,
    kind: "co_changed",
    provenance: "derived",
    reason: STEP_TEXT.co_changed[language](count),
  };
}

export function stepReason(edge: GraphEdge, from: GraphNode, to: GraphNode, language: DisplayLanguage): string {
  if (edge.reason) {
    return edge.reason;
  }
  const forward = edge.from === from.id;
  const [source, target] = forward ? [from, to] : [to, from];
  const kind = edge.kind === "co_changed" ? "related" : edge.kind;
  return STEP_TEXT[kind][language](source.label, target.label);
}
