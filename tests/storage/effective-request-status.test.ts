// What a read says of a request that stalled does not depend on the write lock:
// read(DB, t | another program writes) = read(mark(DB, t), t), for every read that tells a request's status.
import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionQuery } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const undo: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  for (const step of undo.splice(0).reverse()) step();
});

const NOW = Date.parse("2031-05-01T12:00:00.000Z");
const TIMEOUT_MS = 30 * 60 * 1000;
const EARLIER = NOW - TIMEOUT_MS;
const iso = (at: number) => new Date(at).toISOString();
beforeEach(() => {
  vi.useFakeTimers({ now: EARLIER, toFake: ["Date"] });
});

const REASONS = {
  agent_review_requests: "Agent 審查超過 30 分鐘仍未完成，可重新處理。",
  knowledge_candidate_requests: "Knowledge 候選整理超過 30 分鐘仍未完成，可重新處理。",
  metadata_backfill_requests: "補資料請求超過 30 分鐘仍未完成，已標記為可重試；原有 Session 資料未被清除。",
  report_synthesis_requests: "報告提煉超過 30 分鐘仍未完成，已標記為可重試；原始報告與既有摘要未受影響。",
} as const;
type Queue = keyof typeof REASONS;
const QUEUES = Object.keys(REASONS) as Queue[];
const EXPORTED_QUEUES = ["agent_review_requests", "knowledge_candidate_requests"] as const;
type ExportedQueue = (typeof EXPORTED_QUEUES)[number];

type Row = Record<string, string | number | null>;

function insert(db: DatabaseSync, table: string, row: Row): void {
  const names = Object.keys(row);
  db.prepare(`INSERT INTO ${table} (${names.join(", ")}) VALUES (${names.map(() => "?").join(", ")})`).run(
    ...Object.values(row),
  );
}

/** Small and seeded: a failing world is the same world every time. */
function randomOf(seed: number): (below: number) => number {
  let state = seed + 1;
  return (below) => {
    state = (Math.imul(state, 1_103_515_245) + 12_345) >>> 0;
    return Math.floor((state / 2 ** 32) * below);
  };
}

interface World {
  readonly file: string;
  readonly projects: readonly string[];
  readonly roots: readonly string[];
  readonly requests: ReadonlyArray<{ queue: Queue; id: string; projectId: string | null }>;
}

const OPEN = new Set(["pending", "processing"]);
const CLOSED = ["failed", "completed", "cancelled"];
const DAYS = ["2030-01-01", "2030-01-02"];
/** A request that is open has one. */
const CALENDARS = [null, "c1", "c2"];
/** Around the timeout, and well inside it. */
const ACTIVE = [0, 1, -1, 60_000, -60_000].map((ms) => EARLIER + ms);

function world(seed: number): World {
  const parent = makeTemporaryDirectory("wi-effective-status-");
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const file = join(parent, "work.sqlite");
  const store = new WorkIntelligenceStore(file);
  const db = store.databaseHandle;
  const random = randomOf(seed);
  const roots = ["one", "two", "paused"].map((name) => join(parent, name));
  const projects = roots.map((root) => {
    mkdirSync(root);
    const { id } = store.addProject(root.slice(parent.length + 1), root);
    store.updateProject(id, { status: "tracked" });
    return id;
  });
  const requests: World["requests"][number][] = [];
  const add = (queue: Queue, projectId: string | null, status: string, more: Row) => {
    const id = `${queue}-${requests.length}`;
    const closed = status === "completed" || status === "cancelled";
    insert(db, queue, {
      id,
      project_id: projectId,
      status,
      requested_at: iso(EARLIER - 1_000 * random(6)),
      started_at: status === "pending" ? null : iso(ACTIVE[random(ACTIVE.length)]!),
      completed_at: closed ? iso(EARLIER) : null,
      failure_reason: status === "failed" ? "Fictional." : null,
      ...more,
    });
    requests.push({ queue, id, projectId });
  };
  const statusOf = (...others: string[]) => {
    const statuses = ["processing", "processing", "processing", ...others];
    return statuses[random(statuses.length)]!;
  };
  for (const projectId of [...projects, null]) {
    const scope = { scope_type: projectId ? "project" : "all", source_session_ids_json: "[]" };
    // One backfill request of a scope is open, one review and one candidate request of a project.
    const open = random(8);
    for (let index = 0; index < 8; index += 1) {
      const day = DAYS[random(2)]!;
      const key = `${projectId}-${index}`;
      const status = statusOf("pending", "failed", "completed", "cancelled");
      const calendar = CALENDARS[OPEN.has(status) ? 1 + random(2) : random(3)]!;
      add("report_synthesis_requests", projectId, status, {
        idempotency_key: key,
        ...scope,
        period: "day",
        range_from: day,
        range_to: day,
        time_zone: calendar && "UTC",
        calendar_key: calendar,
        calendar_json: calendar && "[1893456000000,1893542400000]",
      });
      add("metadata_backfill_requests", projectId, index === open ? statusOf("pending") : CLOSED[random(3)]!, {
        idempotency_key: key,
        ...scope,
      });
    }
    if (!projectId) continue;
    add("agent_review_requests", projectId, statusOf(), { idempotency_key: `${projectId}-open`, item_count: 0 });
    add("agent_review_requests", projectId, "completed", { idempotency_key: `${projectId}-done`, item_count: 0 });
    add("knowledge_candidate_requests", projectId, statusOf("pending", "failed"), {});
    add("knowledge_candidate_requests", projectId, "completed", {});
  }
  store.updateProject(projects[2]!, { status: "paused" });
  // Put away as it is now: one that then fails is another reminder, and comes back.
  const shown = store.getAttention({ rows: 100 });
  if (shown.outcome !== "attention") throw new Error("The list was refused.");
  for (const item of shown.items) {
    if (!("sourceId" in item) || !item.projectId || random(2) === 0) continue;
    store.updateAttentionPreference({
      projectId: item.projectId,
      kind: item.kind,
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision: 0,
      action: "hide",
    });
  }
  store.close();
  return { file, projects, roots, requests };
}

/** The marking, written out: what it changes and the instant it goes by. */
function mark(db: DatabaseSync, at: number): void {
  for (const queue of QUEUES)
    db.prepare(
      `UPDATE ${queue} SET status = 'failed', failure_reason = ?, completed_at = NULL
       WHERE status = 'processing' AND started_at < ? ${
         queue === "metadata_backfill_requests"
           ? "AND (project_id IS NULL OR project_id IN (SELECT id FROM projects WHERE status = 'tracked'))"
           : ""
       }`,
    ).run(REASONS[queue], iso(at - TIMEOUT_MS));
}

function opened(file: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(file);
  undo.push(() => store.close());
  return store;
}

const BUDGET = { capacity: 900, frame: () => 100, weigh: (row: object) => JSON.stringify(row).length };
const STATUSES = ["pending", "processing", "failed", "completed", "cancelled"] as const;

/** Every page of a walk, each cut as it was; a cursor of the waiting list names the data revision, so it is left out. */
function attentionPages(store: WorkIntelligenceStore, query: AttentionQuery): unknown[] {
  const pages: unknown[] = [];
  for (let cursor: string | undefined; ;) {
    if (pages.length > 200) throw new Error("The walk does not end.");
    const page = store.getAttention({ ...query, cursor });
    if (page.outcome !== "attention") throw new Error(`Refused: ${page.outcome}`);
    const { completeness, ...told } = page;
    pages.push({ ...told, state: completeness.state });
    cursor = "nextCursor" in completeness ? completeness.nextCursor : undefined;
    if (!cursor) return pages;
  }
}

/** Follows the cursors of a request list, which name no revision and are compared with the rest. */
function requestPages<Page extends object>(read: (cursor?: string) => Page): Page[] {
  const pages: Page[] = [];
  for (let cursor: string | undefined; ;) {
    if (pages.length > 200) throw new Error("The walk does not end.");
    const page = read(cursor);
    pages.push(page);
    cursor = (page as { completeness?: { nextCursor?: string } }).completeness?.nextCursor;
    if (!cursor) return pages;
  }
}

/** Every read that says what became of a request, by name. */
function reads({ projects, roots, requests }: World): Record<string, (store: WorkIntelligenceStore) => unknown> {
  const all: Record<string, (store: WorkIntelligenceStore) => unknown> = {};
  for (const projectId of [undefined, projects[0]!, projects[1]!]) {
    const of = projectId === undefined ? "all" : `project ${projects.indexOf(projectId)}`;
    for (const kind of [undefined, "synthesis", "backfill"] as const)
      for (const view of ["visible", "suppressed"] as const) {
        const query = { projectId, kind, view };
        all[`attention ${of} ${kind} ${view}`] = (store) => store.getAttention({ ...query, rows: 100 });
        all[`attention pages ${of} ${kind} ${view}`] = (store) => attentionPages(store, { ...query, limit: 3 });
      }
    for (const status of [undefined, ...STATUSES]) {
      all[`synthesis list ${of} ${status}`] = (store) => store.listReportSynthesisRequests({ projectId, status });
      all[`backfill list ${of} ${status}`] = (store) => store.listMetadataBackfillRequests({ projectId, status });
      for (const paged of [{ limit: 2 }, { budget: BUDGET }]) {
        all[`synthesis pages ${of} ${status} ${Object.keys(paged)[0]}`] = (store) =>
          requestPages((cursor) => store.listReportSynthesisRequestsByCursor({ projectId, status, cursor, ...paged }));
        all[`backfill pages ${of} ${status} ${Object.keys(paged)[0]}`] = (store) =>
          requestPages((cursor) => store.listMetadataBackfillRequestsByCursor({ projectId, status, cursor, ...paged }));
      }
      for (const page of [1, 2])
        all[`review list ${of} ${status} ${page}`] = (store) =>
          store.listAgentReviewRequests({ projectId, status, page, pageSize: 1 });
    }
    all[`candidate list ${of}`] = (store) =>
      store.listKnowledgeCandidates(projectId ? { projectRoot: roots[projects.indexOf(projectId)] } : {});
  }
  for (const { queue, id, projectId } of requests) {
    if (queue === "report_synthesis_requests") {
      all[`synthesis ${id}`] = (store) => store.getReportSynthesisRequest(id);
      for (const status of STATUSES)
        all[`synthesis ${id} ${status}`] = (store) => store.listReportSynthesisRequests({ requestId: id, status });
    }
    if (queue === "metadata_backfill_requests")
      for (const status of [undefined, ...STATUSES])
        all[`backfill ${id} ${status}`] = (store) => store.listMetadataBackfillRequests({ requestId: id, status });
    if (projectId === projects[2]) continue;
    if (queue === "agent_review_requests")
      all[`review resent ${id}`] = (store) =>
        store.createAgentReviewRequest({ projectId: projectId!, idempotencyKey: `${projectId}-open` });
  }
  for (const projectId of [projects[0]!, null])
    for (let index = 0; index < 8; index += 1) {
      const resent = { projectId: projectId ?? undefined, idempotencyKey: `${projectId}-${index}` };
      all[`synthesis resent ${projectId} ${index}`] = (store) =>
        store.createReportSynthesisRequest({ ...resent, period: "day" });
      all[`backfill resent ${projectId} ${index}`] = (store) => store.createMetadataBackfillRequest(resent);
    }
  for (const date of DAYS)
    for (const projectId of [projects[0], undefined])
      all[`report ${date} ${projectId}`] = (store) =>
        store.getReportSynthesisState({ projectId, period: "day", date, timeZone: "UTC" });
  for (const root of roots) all[`context ${root}`] = (store) => contextRequests(store, root);
  all.export = (store) => store.exportProjectData(everyProject(store)).tables;
  return all;
}

/** The requests a context tells an Agent about. */
function contextRequests(store: WorkIntelligenceStore, projectRoot: string): unknown {
  const context = store.getContext(projectRoot) as unknown as Record<string, unknown>;
  return Object.fromEntries(Object.entries(context).filter(([name]) => /request/iu.test(name)));
}

/** The same bytes twice: one that another program is writing to, and one marked beforehand. */
function twins(
  made: World,
  at: number,
  locked: boolean,
): { held: WorkIntelligenceStore; marked: WorkIntelligenceStore } {
  const markedFile = `${made.file}.marked`;
  copyFileSync(made.file, markedFile);
  const marker = new DatabaseSync(markedFile);
  mark(marker, at);
  marker.close();
  const held = opened(made.file);
  const marked = opened(markedFile);
  // What a first read prepares is there before the lock is taken.
  for (const store of [held, marked]) store.getAttention({ kind: "decision" });
  if (!locked) return { held, marked };
  const other = new DatabaseSync(made.file);
  undo.push(() => other.close());
  other.exec("BEGIN IMMEDIATE");
  // A read that waited for the lock would fail at once.
  held.databaseHandle.exec("PRAGMA busy_timeout = 0");
  return { held, marked };
}

const compared = (made: World, locked: boolean): string[] => {
  const { held, marked } = twins(made, NOW, locked);
  return Object.entries(reads(made)).flatMap(([name, read]) =>
    JSON.stringify(read(held)) === JSON.stringify(read(marked)) ? [] : [name],
  );
};

/** What each kind of read says one request of each queue is, the queue's own list first. */
function told(store: WorkIntelligenceStore, id: string, projectId: string): Record<Queue, unknown[]> {
  const attention = (kind: "synthesis" | "backfill") => {
    const page = store.getAttention({ kind, projectId, rows: 100 });
    return page.outcome === "attention" ? page.items.map((item) => "reason" in item && item.reason) : page.outcome;
  };
  const statuses = (found: object, name: string) =>
    (found as Record<string, Array<{ status: string }>>)[name]!.map(({ status }) => status);
  const { tables } = store.exportProjectData(everyProject(store));
  const exported = (queue: ExportedQueue) => tables[queue].map(({ status }) => status);
  const single = store.getReportSynthesisRequest(id);
  return {
    agent_review_requests: [
      statuses(store.listAgentReviewRequests({ projectId }), "requests"),
      exported("agent_review_requests"),
    ],
    knowledge_candidate_requests: [
      statuses(store.listKnowledgeCandidates({}), "openRequests"),
      exported("knowledge_candidate_requests"),
    ],
    metadata_backfill_requests: [
      statuses(store.listMetadataBackfillRequests({ requestId: id }), "requests"),
      attention("backfill"),
    ],
    report_synthesis_requests: [
      statuses(store.listReportSynthesisRequests({ requestId: id }), "requests"),
      attention("synthesis"),
      [single.outcome === "report_synthesis_request_detail" && single.request.status],
    ],
  };
}

/** One tracked project, and one processing request of every queue in it that was last active at `startedAt`. */
function oneOfEach(startedAt: number) {
  const parent = makeTemporaryDirectory("wi-effective-status-");
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const file = join(parent, "work.sqlite");
  const root = join(parent, "one");
  mkdirSync(root);
  const store = opened(file);
  const { id: projectId } = store.addProject("One", root);
  store.updateProject(projectId, { status: "tracked" });
  const scoped = { scope_type: "project", source_session_ids_json: "[]" };
  const more: Record<Queue, Row> = {
    agent_review_requests: { idempotency_key: "k", item_count: 0 },
    knowledge_candidate_requests: {},
    metadata_backfill_requests: { idempotency_key: "k", ...scoped },
    report_synthesis_requests: {
      idempotency_key: "k",
      ...scoped,
      period: "day",
      range_from: DAYS[0]!,
      range_to: DAYS[0]!,
      time_zone: "UTC",
      calendar_key: "c1",
      calendar_json: "[1893456000000,1893542400000]",
    },
  };
  const [requested_at, started_at] = [iso(startedAt), iso(startedAt)];
  for (const queue of QUEUES)
    insert(store.databaseHandle, queue, {
      ...{ id: "request", project_id: projectId, status: "processing", requested_at, started_at },
      ...more[queue],
    });
  return { file, store, projectId };
}

describe("a request that stalled", () => {
  const worlds = Array.from({ length: 12 }, (_, seed) => [seed]);

  // The boundary is in every world: the last activity is the timeout before NOW, a millisecond more and one less.
  it.each(worlds)("is told as marked by every read while another program writes (world %i)", (seed) => {
    const made = world(seed);
    vi.setSystemTime(NOW);
    expect(compared(made, true)).toEqual([]);
  });

  it.each(worlds.slice(0, 3))("is told as marked by every read with the lock free (world %i)", (seed) => {
    const made = world(seed);
    vi.setSystemTime(NOW);
    expect(compared(made, false)).toEqual([]);
  });

  describe.each([true, false])("with the write lock held: %s", (locked) => {
    it.each([
      ["29:59.999", -1, "processing"],
      ["30:00.000", 0, "processing"],
      ["30:00.001", 1, "failed"],
    ] as const)("is %s after its last activity what every read says", (_, past, expected) => {
      const { file, store, projectId } = oneOfEach(NOW - TIMEOUT_MS - past);
      vi.setSystemTime(NOW);
      store.getAttention({ kind: "decision" });
      const other = new DatabaseSync(file);
      undo.push(() => other.close());
      if (locked) other.exec("BEGIN IMMEDIATE");
      for (const [queue, answers] of Object.entries(told(store, "request", projectId)))
        expect({ [queue]: answers }).toEqual({ [queue]: answers.map(() => [expected]) });
    });
  });

  it("is told as completed when the Agent finishes between the look and the marking", () => {
    const { file, store, projectId } = oneOfEach(NOW - 2 * TIMEOUT_MS);
    vi.setSystemTime(NOW);
    const db = store.databaseHandle;
    const other = new DatabaseSync(file);
    undo.push(() => other.close());
    const exec = db.exec.bind(db);
    db.exec = (sql) => {
      if (sql === "BEGIN IMMEDIATE")
        for (const queue of QUEUES)
          other.prepare(`UPDATE ${queue} SET status = 'completed', completed_at = ?`).run(iso(NOW));
      exec(sql);
    };
    const requests = [
      store.listReportSynthesisRequests({}),
      store.listMetadataBackfillRequests({}),
      store.listAgentReviewRequests({ projectId }),
    ].flatMap((list): Array<{ status: string; failureReason?: string }> => ("requests" in list ? list.requests : []));
    expect(requests.map(({ status, failureReason }) => [status, failureReason])).toEqual(
      requests.map(() => ["completed", undefined]),
    );
    expect(requests).toHaveLength(3);
  });

  describe.each([
    [
      "metadata_backfill_requests",
      (store: WorkIntelligenceStore) => store.cancelMetadataBackfillRequest("request"),
      ["metadata_backfill_cancel_rejected", "metadata_backfill_request_cancelled"],
    ],
    [
      "report_synthesis_requests",
      (store: WorkIntelligenceStore) => store.cancelReportSynthesisRequest("request"),
      ["report_synthesis_cancel_rejected", "report_synthesis_request_cancelled"],
    ],
  ] as const)("asked to be cancelled (%s)", (queue, cancel, [rejected, cancelled]) => {
    it("is marked and refused as failed", () => {
      const { store } = oneOfEach(NOW - 2 * TIMEOUT_MS);
      vi.setSystemTime(NOW);
      expect(cancel(store)).toMatchObject({ outcome: rejected, status: "failed" });
      expect(store.databaseHandle.prepare(`SELECT status, failure_reason FROM ${queue}`).get()).toEqual({
        status: "failed",
        failure_reason: REASONS[queue],
      });
    });

    it("is cancelled when its Agent went on before the lock was taken", () => {
      const { file, store } = oneOfEach(NOW - 2 * TIMEOUT_MS);
      vi.setSystemTime(NOW);
      const db = store.databaseHandle;
      const other = new DatabaseSync(file);
      undo.push(() => other.close());
      const exec = db.exec.bind(db);
      db.exec = (sql) => {
        if (sql === "BEGIN IMMEDIATE") other.prepare(`UPDATE ${queue} SET started_at = ?`).run(iso(NOW));
        exec(sql);
      };
      expect(cancel(store)).toMatchObject({ outcome: cancelled });
    });
  });

  it("is left to a read of its own project or of every one, and told as failed until then", () => {
    const { store, projectId } = oneOfEach(NOW - 2 * TIMEOUT_MS);
    vi.setSystemTime(NOW);
    const root = makeTemporaryDirectory("wi-effective-status-other-");
    undo.push(() => rmSync(root, { recursive: true, force: true }));
    const { id: another } = store.addProject("Another", root);
    store.updateProject(another, { status: "tracked" });
    const stored = () =>
      QUEUES.map((queue) => (store.databaseHandle.prepare(`SELECT status FROM ${queue}`).get() as Row).status);
    const readOf = (of: string | undefined) => {
      store.getAttention({ projectId: of });
      store.listAgentReviewRequests({ projectId: of });
      store.listKnowledgeCandidates(of === another ? { projectRoot: root } : {});
    };
    readOf(another);
    expect(stored()).toEqual(QUEUES.map(() => "processing"));
    const { tables } = store.exportProjectData({ projectIds: [projectId] });
    expect(EXPORTED_QUEUES.map((queue) => tables[queue][0]!.status)).toEqual(EXPORTED_QUEUES.map(() => "failed"));
    readOf(undefined);
    expect(stored()).toEqual(QUEUES.map(() => "failed"));
  });
});
