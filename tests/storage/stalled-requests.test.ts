// A request processed for more than 30 minutes is marked failed by the next read of its queue, which never waits for a
// lock, and by a write that decides by its status, or a read of its context, which do.
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

function open() {
  const parent = makeTemporaryDirectory("wi-stalled-requests-");
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "project");
  mkdirSync(root);
  const file = join(parent, "work.sqlite");
  const store = new WorkIntelligenceStore(file);
  undo.push(() => store.close());
  const { id: projectId } = store.addProject("Project", root);
  store.updateProject(projectId, { status: "tracked" });
  return { store, projectId, root, file };
}
type Opened = ReturnType<typeof open>;

const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

interface Queue {
  columns: Record<string, string>;
  read: (opened: Opened) => unknown;
  /** A write that decides by the request's status, and what it answers when the stalled request has been marked. */
  write: (opened: Opened) => unknown;
  answer: Record<string, unknown>;
  context: (opened: Opened) => unknown;
  /** What `context` answers when the stalled request has been marked, and the status it leaves. */
  taken: { outcome: string; status: string };
}

const QUEUES: Record<string, Queue> = {
  agent_review_requests: {
    columns: { idempotency_key: "k", item_count: "0" },
    read: ({ store, projectId }) => store.listAgentReviewRequests({ projectId }),
    write: ({ store, projectId }) => store.createAgentReviewRequest({ projectId, idempotencyKey: "next" }),
    answer: { outcome: "agent_review_request", duplicate: true, request: { status: "failed" } },
    context: ({ store }) => store.getAgentReviewContext({ requestId: "request" }),
    taken: { outcome: "agent_review_context", status: "processing" },
  },
  knowledge_candidate_requests: {
    columns: {},
    read: ({ store }) => store.listKnowledgeCandidates({}),
    write: ({ store, root }) => store.requestKnowledgeCandidates(root),
    answer: { outcome: "knowledge_candidate_request", duplicate: true, request: { status: "failed" } },
    context: ({ store }) => store.getKnowledgeCandidateContext({ requestId: "request" }),
    taken: { outcome: "knowledge_candidate_context", status: "processing" },
  },
  metadata_backfill_requests: {
    columns: { idempotency_key: "k", scope_type: "project", source_session_ids_json: "[]" },
    read: ({ store }) => store.listMetadataBackfillRequests({}),
    write: ({ store, projectId }) => store.createMetadataBackfillRequest({ projectId }),
    answer: { outcome: "metadata_backfill_not_needed" },
    context: ({ store }) => store.getMetadataBackfillContext({ requestId: "request" }),
    taken: { outcome: "metadata_backfill_request_not_ready", status: "failed" },
  },
  report_synthesis_requests: {
    columns: {
      idempotency_key: "k",
      scope_type: "project",
      period: "day",
      range_from: "2030-01-01",
      range_to: "2030-01-01",
      time_zone: "UTC",
      calendar_key: "k",
      calendar_json: "[1893456000000,1893542400000]",
      source_session_ids_json: "[]",
    },
    read: ({ store }) => store.listReportSynthesisRequests({}),
    write: ({ store }) => store.retryReportSynthesisRequest("request"),
    answer: { outcome: "report_synthesis_request_retried", duplicate: false },
    context: ({ store }) => store.getReportSynthesisContext({ requestId: "request" }),
    taken: { outcome: "report_synthesis_request_not_ready", status: "failed" },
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

/** Another program that writes for `ms` more after this resolves. */
async function writeElsewhere(file: string, ms: number): Promise<void> {
  const other = spawn(
    process.execPath,
    [
      "--input-type=module",
      "-e",
      `import { DatabaseSync } from "node:sqlite";
       const db = new DatabaseSync(process.argv[1]);
       db.exec("BEGIN IMMEDIATE");
       process.stdout.write("held");
       setTimeout(() => { db.exec("ROLLBACK"); db.close(); }, Number(process.argv[2]));`,
      file,
      String(ms),
    ],
    { stdio: ["ignore", "pipe", "inherit"] },
  );
  undo.push(() => other.kill());
  await once(other.stdout, "data");
}

function millisecondsOf(operation: () => unknown): number {
  const start = performance.now();
  operation();
  return performance.now() - start;
}

describe.each(Object.keys(QUEUES))("a stalled request of %s", (table) => {
  const { read, write, answer, context, taken } = QUEUES[table]!;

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

  it("is marked before a write decides by its status, after another program's write", async () => {
    const opened = open();
    processing(opened, table, minutesAgo(31));
    await writeElsewhere(opened.file, 300);
    expect(write(opened)).toMatchObject(answer);
  });

  it("stays as it is when it finishes between the look and the write", () => {
    const opened = open();
    const status = processing(opened, table, minutesAgo(31));
    const db = opened.store.databaseHandle;
    const other = new DatabaseSync(opened.file);
    undo.push(() => other.close());
    const exec = db.exec.bind(db);
    db.exec = (sql) => {
      if (sql === "BEGIN IMMEDIATE") other.exec(`UPDATE ${table} SET status = 'completed'`);
      exec(sql);
    };
    read(opened);
    expect(status()).toBe("completed");
  });

  it("is taken before its context is answered when it was pending at the look", () => {
    const opened = open();
    const status = processing(opened, table, minutesAgo(31));
    const db = opened.store.databaseHandle;
    db.exec(`UPDATE ${table} SET status = 'pending', started_at = NULL`);
    const other = new DatabaseSync(opened.file);
    undo.push(() => other.close());
    const prepare = db.prepare.bind(db);
    const exec = db.exec.bind(db);
    let looked = false;
    let stalled = false;
    db.prepare = (sql, ...rest) => {
      looked ||= sql === `SELECT status FROM ${table} WHERE id = ?`;
      return prepare(sql, ...rest);
    };
    db.exec = (sql) => {
      if (looked && !stalled) {
        stalled = true;
        other.prepare(`UPDATE ${table} SET status = 'processing', started_at = ?`).run(minutesAgo(31));
      }
      exec(sql);
    };
    expect(context(opened)).toMatchObject({ outcome: taken.outcome });
    expect(stalled).toBe(true);
    expect(status()).toBe(taken.status);
    const { started_at } = prepare(`SELECT started_at FROM ${table}`).get() as { started_at: string };
    expect(started_at > minutesAgo(30)).toBe(taken.status === "processing");
  });

  it("does not answer its context while another program writes", () => {
    const opened = open();
    const status = processing(opened, table, minutesAgo(31));
    opened.store.databaseHandle.exec("PRAGMA busy_timeout = 50");
    const release = holdWriteLock(opened.file);
    expect(() => context(opened)).toThrow(/locked|busy/u);
    expect(status()).toBe("processing");

    release();
    expect(context(opened)).toMatchObject({ outcome: taken.outcome });
    expect(status()).toBe(taken.status);
  });

  it("asks for no lock when none is stalled", () => {
    const opened = open();
    processing(opened, table, minutesAgo(29));
    read(opened);
    const db = opened.store.databaseHandle;
    const statements: string[] = [];
    const exec = db.exec.bind(db);
    db.exec = (sql) => {
      statements.push(sql);
      exec(sql);
    };
    read(opened);
    expect(statements.filter((sql) => sql.startsWith("BEGIN IMMEDIATE"))).toEqual([]);
  });
});

it("publishes no summary for a report request out of time, after another program's write", async () => {
  const opened = open();
  const status = processing(opened, "report_synthesis_requests", minutesAgo(31));
  await writeElsewhere(opened.file, 300);
  const answer = opened.store.saveReportSummary({
    requestId: "request",
    title: "Fictional",
    executiveSummary: "Fictional",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [],
    generatedByAgent: "Fictional",
    promptVersion: "1",
  });
  expect(answer).toMatchObject({ outcome: "report_summary_request_not_ready", status: "failed" });
  expect(status()).toBe("failed");
});

it.each([
  [
    "report_synthesis_requests",
    (store: WorkIntelligenceStore) => store.getReportSynthesisContext({ requestId: "request" }),
  ],
  [
    "metadata_backfill_requests",
    (store: WorkIntelligenceStore) => store.getMetadataBackfillContext({ requestId: "request" }),
  ],
] as const)("is not brought back by a read of its context (%s)", (table, read) => {
  const opened = open();
  const status = processing(opened, table, minutesAgo(31));
  expect(read(opened.store)).toMatchObject({ outcome: expect.stringMatching(/not_ready$/u) });
  expect(status()).toBe("failed");
});

it("leaves the metadata request of a paused project as it is", () => {
  const opened = open();
  const status = processing(opened, "metadata_backfill_requests", minutesAgo(31));
  opened.store.databaseHandle.prepare("UPDATE projects SET status = 'paused'").run();
  opened.store.listMetadataBackfillRequests({});
  expect(status()).toBe("processing");
});
