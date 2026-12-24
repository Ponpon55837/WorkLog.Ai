// A product store with the path tables held where a test wants them, a file history read over it that never catches up,
// and what a read must answer by the plainest loops over `pathTruth` (#659). Shares nothing with the reader.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import type { FileHistoryQuery, FileHistoryQueryResult, SkippedResult } from "../../packages/core/src/index.js";
import type { PolicyDecision } from "../../packages/core/src/index.js";
import { FileHistoryService } from "../../packages/storage/src/file-history-service.js";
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
  const settleTables = (): void => settle(db, projection);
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
  /** No Session of the project was passed over. */
  readonly complete: boolean;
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
  return {
    members,
    verification,
    withDecisions: decided.length,
    pendingItems: pending.length,
    broadChanges: members.filter((member) => member.broad).length,
    complete: !truth.skips.some((skip) => skip.project_id === projectId),
  };
}
