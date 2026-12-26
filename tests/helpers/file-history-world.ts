// A product store with the path tables held where a test wants them, a file history read over it that never catches up,
// and what a read must answer by the plainest loops over `pathTruth` (#659). Shares nothing with the reader.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FileHistoryQuery, FileHistoryQueryResult, SkippedResult } from "../../packages/core/src/index.js";
import type { PolicyDecision } from "../../packages/core/src/index.js";
import { FileHistoryService } from "../../packages/storage/src/file-history-service.js";
import { KNOWLEDGE_APPLIES } from "../../packages/storage/src/projector/knowledge-applies.js";
import { sessionPathsProjection } from "../../packages/storage/src/projector/session-paths.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { hashOf, pathTruth } from "./session-paths-truth.js";
import { closeStore, openStore, settle, type Opened } from "./session-paths-world.js";
import { all } from "./projector-toy.js";

export interface World {
  readonly store: WorkIntelligenceStore;
  readonly db: DatabaseSync;
  readonly projects: Array<{ id: string; name: string; root: string }>;
  addProject(name: string): { id: string; name: string; root: string };
  /** Brings the path tables to the facts. */
  settle(): void;
  /** The product's read over these tables, without the catch-up before its transaction. */
  read(query: FileHistoryQuery): FileHistoryQueryResult | SkippedResult;
  close(): void;
}

export function world(bits: 3 | 48 = 48): World {
  const opened: Opened = openStore();
  const { store, db, directory } = opened;
  const projection = sessionPathsProjection(bits === 3 ? (project, text) => hashOf(project, text, 3) : undefined);
  const hash = (project: string, text: string): number => hashOf(project, text, bits);
  const service = new FileHistoryService(db, {
    checkProjectRoot: (root) =>
      (store as unknown as { checkProjectRoot(root: string): PolicyDecision }).checkProjectRoot(root),
    readOnly: true,
    paths: { projection, hash },
  });
  const projects: World["projects"] = [];
  const settleTables = (): void => {
    settle(db, projection);
    settle(db, KNOWLEDGE_APPLIES);
  };
  settleTables();
  return {
    store,
    db,
    projects,
    addProject(name) {
      const root = join(directory, name);
      mkdirSync(root, { recursive: true });
      const { id } = store.addProject(name, root);
      store.updateProject(id, { status: "tracked" });
      const added = { id, name, root };
      projects.push(added);
      return added;
    },
    settle: settleTables,
    read: (query) => service.get(query),
    close: () => closeStore(opened),
  };
}

interface Member {
  readonly id: string;
  readonly completedAt: number;
  readonly walkSeq: number;
  readonly status: string;
  readonly broad: boolean;
}

export interface Truth {
  /** Newest first. */
  readonly members: Member[];
  readonly verification: Record<string, number>;
  readonly withDecisions: number;
  readonly pendingItems: number;
  readonly broadChanges: number;
  /** The recorded spellings of the key, the most used first, when they and, in `exact`, the asked one are two or more. */
  readonly spellings: Array<{ path: string; sessions: number }>;
  /** Per member Session, what its renames brought into the path. */
  readonly hints: Map<string, { previousPaths: string[]; uncertain: boolean }>;
  /** No Session of the project was passed over. */
  readonly complete: boolean;
}

const bytes = (a: string, b: string): number => Buffer.compare(Buffer.from(a), Buffer.from(b));
const keyOf = (path: string): string => path.normalize("NFC").toLowerCase().normalize("NFC");

/** Backslashes to `/`, runs of `/` to one, a leading `./` and a trailing `/` off. */
function spelled(path: string): string {
  return path
    .split("\\")
    .join("/")
    .split(/\/+/)
    .join("/")
    .replace(/^(\.\/)+/, "")
    .replace(/\/$/, "");
}

/**
 * The previous paths of one Session's renames into `match`. Uncertain with several sources, or when a rename into the
 * path shares a file with another rename of the Session: the record holds no order.
 */
function hintOf(changesJson: string, mode: "key" | "exact", match: string) {
  let list: unknown;
  try {
    list = JSON.parse(changesJson);
  } catch {
    return undefined;
  }
  if (!Array.isArray(list)) return undefined;
  const same = mode === "exact" ? (path: string) => path : keyOf;
  const renames: Array<{ from: string; to: string }> = [];
  for (const item of list as Array<{ path?: unknown; previousPath?: unknown; status?: unknown } | null>) {
    if (item?.status !== "renamed" || typeof item.path !== "string" || typeof item.previousPath !== "string") continue;
    const [from, to] = [spelled(item.previousPath), spelled(item.path)];
    if (from && to && same(from) !== same(to)) renames.push({ from, to });
  }
  const into = renames.filter((rename) => same(rename.to) === match);
  if (into.length === 0) return undefined;
  const previousPaths = [...new Set(into.map((rename) => rename.from))].sort(bytes);
  const chained = into.some((edge) =>
    renames.some((other) => same(other.to) === same(edge.from) || same(other.from) === same(edge.to)),
  );
  return { previousPaths, uncertain: previousPaths.length > 1 || chained };
}

/** The Sessions of one path (`match`: the key in `key` mode, the spelling in `exact`) as the facts give them. */
export function truthOf(db: DatabaseSync, projectId: string, mode: "key" | "exact", match: string): Truth {
  const truth = pathTruth(db);
  const members = truth.rows
    .filter(
      (row) =>
        row.project_id === projectId &&
        (mode === "key" ? row.path_key === match && row.key_head === 1 : row.path_exact === match),
    )
    .map((row) => ({
      id: row.session_id as string,
      completedAt: row.completed_at as number,
      walkSeq: row.session_walk_seq as number,
      status: row.verification_status as string,
      broad: (row.file_count as number) > 20,
    }))
    .sort((a, b) => b.completedAt - a.completedAt || b.walkSeq - a.walkSeq);
  const ids = new Set(members.map((member) => member.id));
  const verification: Record<string, number> = {};
  for (const member of members) verification[member.status] = (verification[member.status] ?? 0) + 1;
  const decided = all<{ id: string; work_summary_json: string | null }>(
    db,
    "SELECT id, work_summary_json FROM sessions",
  ).filter((row) => ids.has(row.id) && (JSON.parse(row.work_summary_json ?? "{}").decisions ?? []).length > 0);
  const pending = all<{ source_session_id: string }>(
    db,
    "SELECT source_session_id FROM outstanding_items WHERE status = 'pending'",
  ).filter((row) => ids.has(row.source_session_id));
  const spellings = new Map<string, number>();
  for (const row of truth.rows) {
    if (row.project_id !== projectId || row.path_key !== (mode === "key" ? match : keyOf(match))) continue;
    spellings.set(row.path_exact as string, (spellings.get(row.path_exact as string) ?? 0) + 1);
  }
  const named = new Set([...spellings.keys(), ...(mode === "exact" ? [match] : [])]);
  const hints: Truth["hints"] = new Map();
  for (const row of all<{ id: string; changes: string }>(
    db,
    "SELECT id, changed_file_changes_json AS changes FROM sessions",
  )) {
    const hint = ids.has(row.id) ? hintOf(row.changes, mode, match) : undefined;
    if (hint) hints.set(row.id, hint);
  }
  return {
    members,
    spellings:
      named.size > 1
        ? [...spellings]
            .map(([path, sessions]) => ({ path, sessions }))
            .sort((a, b) => b.sessions - a.sessions || bytes(a.path, b.path))
            .slice(0, 5)
        : [],
    hints,
    verification,
    withDecisions: decided.length,
    pendingItems: pending.length,
    broadChanges: members.filter((member) => member.broad).length,
    complete: !truth.skips.some((skip) => skip.project_id === projectId),
  };
}
