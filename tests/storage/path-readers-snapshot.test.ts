// The three readers of the path projection against the reads they replaced (#659), on one snapshot of a random history:
// the graph's file totals, the all-time hotspots and the file history are the same, item by item.
import assert from "node:assert/strict";
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { truthOf } from "../helpers/file-history-world.js";
import { all } from "../helpers/projector-toy.js";
import { addSharedFiles, runReadHistories, type Opened } from "../helpers/session-paths-world.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../helpers/seeded-ids.js")).seededIds(await original()));

const HISTORIES = Number(process.env.HISTORIES ?? 12);
const FIRST_SEED = Number(process.env.FIRST_SEED ?? 5_000);
const STEPS = 60;
const seen = { snapshots: 0, hotspots: 0, historyPaths: 0, historySessions: 0 };

const LIST = `CASE WHEN json_valid(s.changed_files_json)
  THEN CASE WHEN json_type(s.changed_files_json) = 'array' THEN s.changed_files_json ELSE '[]' END ELSE '[]' END`;
const LIVE = "sessions s JOIN projects p ON p.id = s.project_id AND p.status = 'tracked'";

/** The first page's two counts as schema 77 made them: every live Session's list expanded. */
function formerTotals(db: DatabaseSync) {
  const [{ edges }] = all<{ edges: number }>(
    db,
    `SELECT COALESCE(SUM(json_array_length(${LIST})), 0) AS edges FROM ${LIVE} WHERE s.voided_at IS NULL`,
  ) as [{ edges: number }];
  const [{ files }] = all<{ files: number }>(
    db,
    `SELECT COUNT(*) AS files FROM (
       SELECT DISTINCT s.project_id, f.value FROM ${LIVE}, json_each(${LIST}) f WHERE s.voided_at IS NULL)`,
  ) as [{ files: number }];
  return { files, edges };
}

interface Ranked {
  project_id: string;
  path_key: string;
  session_count: number;
  failed_count: number;
  not_run_count: number;
  last_changed_at: number;
}

/** The all-time hotspots as they were read: the first `limit` paths of each project, then sorted together here. */
function formerHotspots(db: DatabaseSync, limit: number) {
  const top = db.prepare(
    `SELECT p.id AS project_id, s.* FROM path_stats s JOIN projects p ON p.walk_seq = s.project WHERE p.id = ?
     ORDER BY session_count DESC, failed_count DESC, last_changed_at DESC, path_key ASC LIMIT ?`,
  );
  const bytes = (a: string, b: string) => Buffer.compare(Buffer.from(a), Buffer.from(b));
  return all<{ id: string }>(db, "SELECT id FROM projects WHERE status = 'tracked'")
    .flatMap(({ id }) => top.all(id, limit) as unknown as Ranked[])
    .sort(
      (a, b) =>
        b.session_count - a.session_count ||
        b.failed_count - a.failed_count ||
        b.last_changed_at - a.last_changed_at ||
        bytes(a.path_key, b.path_key) ||
        bytes(a.project_id, b.project_id),
    )
    .slice(0, limit)
    .map((row) => ({
      projectId: row.project_id,
      key: row.path_key,
      sessionCount: row.session_count,
      failedCount: row.failed_count,
      notRunCount: row.not_run_count,
      lastChangedAt: new Date(row.last_changed_at).toISOString(),
    }));
}

const keyOf = (path: string) => path.normalize("NFC").toLowerCase().normalize("NFC");

/** Every Session of the path, page by page, newest first; undefined while the index passes a Session over. */
function historyOf({ store }: Opened, projectRoot: string, path: string): string[] | undefined {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const read = store.getFileHistory({ projectRoot, paths: [path], limit: 2, ...(cursor ? { cursor } : {}) });
    assert(read.outcome === "file_history" || read.outcome === "file_history_page", read.outcome);
    const page = read.outcome === "file_history" ? read.files[0]!.recent : read;
    if (page.completeness.state === "pending") return undefined;
    ids.push(...page.items.map((item) => item.id!));
    cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
  } while (cursor);
  return ids;
}

function check(opened: Opened, next: (n: number) => number, settled: boolean): void {
  if (!settled) return;
  const { store, db } = opened;
  seen.snapshots += 1;
  const graph = store.getGraph({});
  assert(graph.outcome === "graph");
  const former = formerTotals(db);
  assert.equal(graph.totalNodesByKind!.file, former.files);
  assert.equal(graph.totalEdges! - otherEdges(db), former.edges);

  for (const limit of [1, 5, 50]) {
    const hotspots = store.getHotspots({ limit });
    assert(hotspots.outcome === "hotspots");
    const told = hotspots.items.map(({ projectId, path, sessionCount, failedCount, notRunCount, lastChangedAt }) => ({
      projectId,
      key: keyOf(path),
      sessionCount,
      failedCount,
      notRunCount,
      lastChangedAt,
    }));
    assert.deepEqual(told, formerHotspots(db, limit));
    seen.hotspots += told.length;
  }

  const paths = all<{ id: string; root: string; path_key: string }>(
    db,
    `SELECT DISTINCT p.id, p.root_path AS root, sp.path_key FROM session_paths sp
     JOIN projects p ON p.walk_seq = sp.project AND p.status = 'tracked' ORDER BY 1, 2`,
  );
  for (let question = 0; paths.length > 0 && question < 5; question += 1)
    checkHistory(opened, paths[next(paths.length)]!);
  // A project that passes a Session over answers no history, so one without a gap is asked last.
  const { id, root } = addSharedFiles(opened, next, ["shared.ts"]);
  assert(checkHistory(opened, { id, root, path_key: "shared.ts" }));
}

/** Whether the path's history could be told; told, it is every Session the facts give. */
function checkHistory(
  opened: Opened,
  { id, root, path_key: key }: { id: string; root: string; path_key: string },
): boolean {
  const ids = historyOf(opened, root, key);
  if (!ids) return false;
  assert.deepEqual(
    ids,
    truthOf(opened.db, id, "key", key).members.map((member) => member.id),
    `${id} ${key}`,
  );
  seen.historyPaths += 1;
  seen.historySessions += ids.length;
  return true;
}

/** The first page's edges that are not a Session's files. */
function otherEdges(db: DatabaseSync): number {
  const live =
    "SELECT s.id FROM sessions s JOIN projects p ON p.id = s.project_id AND p.status = 'tracked' WHERE s.voided_at IS NULL";
  const count = (sql: string) => all<{ n: number }>(db, sql)[0]!.n;
  return (
    count(`SELECT COUNT(*) AS n FROM (${live})`) +
    count(`SELECT COUNT(*) AS n FROM knowledge k JOIN projects p ON p.id = k.project_id AND p.status = 'tracked'
           WHERE k.status = 'active'`) +
    count(`SELECT COUNT(*) AS n FROM evidence WHERE voided_at IS NULL AND session_id IN (${live})`) +
    count(`SELECT COUNT(*) AS n FROM session_links WHERE removed_at IS NULL
           AND session_id IN (${live}) AND related_session_id IN (${live})`)
  );
}

describe("the readers of the path projection against the reads they replaced", () => {
  it("answer the same on one snapshot, item by item", { timeout: 600_000 }, () => {
    runReadHistories({ seed: FIRST_SEED, count: HISTORIES, steps: STEPS }, check);
    console.log(JSON.stringify({ histories: HISTORIES, seen }));
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });
});
