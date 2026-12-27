// A request processed for more than 30 minutes is marked failed by the next read of its queue, which never waits for a lock.
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

function open() {
  const parent = mkdtempSync(join(tmpdir(), "wi-stalled-requests-"));
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "project");
  mkdirSync(root);
  const file = join(parent, "work.sqlite");
  const store = new WorkIntelligenceStore(file);
  undo.push(() => store.close());
  const { id: projectId } = store.addProject("Project", root);
  store.updateProject(projectId, { status: "tracked" });
  return { store, projectId, file };
}
type Opened = ReturnType<typeof open>;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const QUEUES: Record<string, { columns: Record<string, string>; read: (opened: Opened) => unknown }> = {
  agent_review_requests: {
    columns: { idempotency_key: "k", item_count: "0" },
    read: ({ store, projectId }) => store.listAgentReviewRequests({ projectId }),
  },
  knowledge_candidate_requests: {
    columns: {},
    read: ({ store }) => store.listKnowledgeCandidates({}),
  },
  metadata_backfill_requests: {
    columns: { idempotency_key: "k", scope_type: "project", source_session_ids_json: "[]" },
    read: ({ store }) => store.listMetadataBackfillRequests({}),
  },
  report_synthesis_requests: {
    columns: {
      idempotency_key: "k",
      scope_type: "project",
      period: "day",
      range_from: "2030-01-01",
      range_to: "2030-01-01",
      calendar_key: "k",
      calendar_json: "{}",
      source_session_ids_json: "[]",
    },
    read: ({ store }) => store.listReportSynthesisRequests({}),
  },
};

function processing({ store, projectId }: Opened, table: string, startedAt: string): () => string {
  const row = {
    id: "request",
    project_id: projectId,
    status: "processing",
    requested_at: startedAt,
    started_at: startedAt,
    ...QUEUES[table]!.columns,
  };
  const names = Object.keys(row);
  store.databaseHandle
    .prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`)
    .run(...Object.values(row));
  return () => (store.databaseHandle.prepare(`SELECT status FROM ${table}`).get() as { status: string }).status;
}

/** Another program in the middle of a write. */
function holdWriteLock(file: string): () => void {
  const other = new DatabaseSync(file);
  undo.push(() => other.close());
  other.exec("BEGIN IMMEDIATE");
  return () => other.exec("ROLLBACK");
}

function millisecondsOf(operation: () => unknown): number {
  const start = performance.now();
  operation();
  return performance.now() - start;
}

describe.each(Object.keys(QUEUES))("a stalled request of %s", (table) => {
  const { read } = QUEUES[table]!;

  it("is marked failed after the timeout and not before", () => {
    const early = open();
    const earlyStatus = processing(early, table, minutesAgo(29));
    read(early);
    expect(earlyStatus()).toBe("processing");

    const late = open();
    const lateStatus = processing(late, table, minutesAgo(31));
    read(late);
    expect(lateStatus()).toBe("failed");
  });

  it.each([29, 31])("keeps no read waiting for another program's write (%i minutes)", (minutes) => {
    const opened = open();
    const status = processing(opened, table, minutesAgo(minutes));
    const release = holdWriteLock(opened.file);
    // The connection waits 5 s for a lock it asks for.
    expect(millisecondsOf(() => read(opened))).toBeLessThan(2_500);
    expect(status()).toBe("processing");

    release();
    read(opened);
    expect(status()).toBe(minutes > 30 ? "failed" : "processing");
  });
});

it("leaves the metadata request of a paused project as it is", () => {
  const opened = open();
  const status = processing(opened, "metadata_backfill_requests", minutesAgo(31));
  opened.store.databaseHandle.prepare("UPDATE projects SET status = 'paused'").run();
  opened.store.listMetadataBackfillRequests({});
  expect(status()).toBe("processing");
});
