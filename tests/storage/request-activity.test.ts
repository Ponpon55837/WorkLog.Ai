// A request stalls 30 minutes after the Agent's last action on it: its claim, every read of its context and every
// write into it. A read counts itself without waiting for another writer.
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { capture } from "../helpers/query-plan.js";
import { fixture, type Fixture } from "../helpers/repro-fixture.js";
import { asRead } from "../helpers/submit-as-read.js";

const SESSIONS = 6;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2026-03-01T12:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
});

const minutes = (count: number) => vi.advanceTimersByTime(count * 60_000);

interface Opened {
  f: Fixture;
  owner: { id: string; root: string };
  sessions: string[];
}

function open(): Opened {
  const f = fixture({ onDisk: true });
  const owner = f.project("a");
  const sessions = Array.from({ length: SESSIONS }, (_, index) => {
    const result = f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: `s${index}`,
      title: `Session ${index}`,
      summary: `Fictional summary ${index}.`,
      completedAt: "2026-02-27T09:00:00.000Z",
      workSummary: {
        outcomes: ["Outcome"],
        scope: [],
        decisions: [{ text: `Decision ${index}`, origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
      changedFiles: ["src/a.ts"],
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  });
  return { f, owner, sessions };
}

interface Answer {
  outcome: string;
  completeness?: object;
}

interface Queue {
  table: string;
  create: (opened: Opened) => string;
  read: (opened: Opened, requestId: string, cursor?: string) => Answer;
  list: (opened: Opened) => unknown;
  context: string;
}

function created(result: object): string {
  const { request } = result as { request?: { id: string } };
  if (!request) throw new Error(JSON.stringify(result));
  return request.id;
}

const REPORT: Queue = {
  table: "report_synthesis_requests",
  create: ({ f, owner }) =>
    created(
      f.store.createReportSynthesisRequest({
        period: "week",
        date: "2026-02-27",
        timeZone: "UTC",
        projectId: owner.id,
      }),
    ),
  read: ({ f }, requestId, cursor) => f.store.getReportSynthesisContext({ requestId, limit: 1, cursor }),
  list: ({ f }) => f.store.listReportSynthesisRequests({}),
  context: "report_context",
};

const BACKFILL: Queue = {
  table: "metadata_backfill_requests",
  create: ({ f, owner }) => created(f.store.createMetadataBackfillRequest({ projectId: owner.id })),
  read: ({ f }, requestId, cursor) => f.store.getMetadataBackfillContext({ requestId, limit: 1, cursor }),
  list: ({ f }) => f.store.listMetadataBackfillRequests({}),
  context: "metadata_backfill_context",
};

const REVIEW: Queue = {
  table: "agent_review_requests",
  create: ({ f, owner }) => created(f.store.requestAgentReview({ projectRoot: owner.root, idempotencyKey: "review" })),
  read: ({ f }, requestId, cursor) =>
    f.store.getAgentReviewContext({
      requestId,
      cursor,
      budget: { capacity: 2_000, frame: () => 0, weigh: () => 1_500 },
    }),
  list: ({ f, owner }) => f.store.listAgentReviewRequests({ projectId: owner.id }),
  context: "agent_review_context",
};

const CANDIDATES: Queue = {
  table: "knowledge_candidate_requests",
  create: ({ f, owner }) => created(f.store.requestKnowledgeCandidates(owner.root)),
  read: ({ f }, requestId) => f.store.getKnowledgeCandidateContext({ requestId }),
  list: ({ f }) => f.store.listKnowledgeCandidates({}),
  context: "knowledge_candidate_context",
};

const QUEUES = [REPORT, BACKFILL, REVIEW, CANDIDATES];

function row({ f }: Opened, queue: Queue, requestId: string) {
  return f.db.prepare(`SELECT * FROM ${queue.table} WHERE id = ?`).get(requestId) as {
    status: string;
    started_at: string;
    read_revision?: number;
  };
}

const cursorAfter = ({ completeness }: Answer) => (completeness as { nextCursor?: string } | undefined)?.nextCursor;

/** Claims the request and gives each later read the cursor of the page before it, from the start once they run out. */
function reader(opened: Opened, queue: Queue, requestId: string) {
  let cursor: string | undefined;
  return () => {
    const answer = queue.read(opened, requestId, cursor);
    expect(answer.outcome).toBe(queue.context);
    cursor = cursorAfter(answer);
    return answer;
  };
}

describe.each(QUEUES)("a request of $table", (queue) => {
  it("stalls 30 minutes after the last read of its context, not after its claim", () => {
    const opened = open();
    const id = queue.create(opened);
    const read = reader(opened, queue, id);
    read();
    for (let page = 0; page < 2; page += 1) {
      minutes(29);
      read();
    }

    minutes(30);
    queue.list(opened);
    expect(row(opened, queue, id).status).toBe("processing");
    vi.advanceTimersByTime(1);
    queue.list(opened);
    expect(row(opened, queue, id).status).toBe("failed");
  });

  it("answers a later read without waiting for another program's write, and leaves the mark to the next one", () => {
    const opened = open();
    const id = queue.create(opened);
    queue.read(opened, id);
    const second = cursorAfter(queue.read(opened, id));
    const free = queue.read(opened, id, second);
    const claimed = row(opened, queue, id);
    const other = new DatabaseSync(opened.f.db.location()!);
    other.exec("BEGIN IMMEDIATE");
    minutes(5);

    const start = performance.now();
    const held = queue.read(opened, id, second);
    // The connection waits 5 s for a lock it asks for.
    expect(performance.now() - start).toBeLessThan(2_500);
    expect(held).toEqual(free);
    expect(row(opened, queue, id)).toEqual(claimed);

    other.exec("ROLLBACK");
    other.close();
    queue.read(opened, id, second);
    expect(row(opened, queue, id)).toEqual({ ...claimed, started_at: new Date().toISOString() });
  });
});

describe.each([REPORT, BACKFILL])("a stalled request of $table", (queue) => {
  it("hands no context out, with the reason it failed for", () => {
    const opened = open();
    const id = queue.create(opened);
    queue.read(opened, id);
    minutes(31);

    const answer = queue.read(opened, id);

    expect(answer).toMatchObject({
      outcome: expect.stringMatching(/_request_not_ready$/),
      request: { status: "failed" },
    });
    expect((answer as { reason?: string }).reason).toContain("超過 30 分鐘");
    expect(row(opened, queue, id).status).toBe("failed");
  });
});

describe.each([REVIEW, CANDIDATES])("a stalled request of $table", (queue) => {
  it("is taken up again by the next read of its context", () => {
    const opened = open();
    const id = queue.create(opened);
    queue.read(opened, id);
    minutes(31);
    queue.list(opened);

    expect(queue.read(opened, id).outcome).toBe(queue.context);
    expect(row(opened, queue, id)).toMatchObject({ status: "processing", started_at: new Date().toISOString() });
  });
});

/** Reads a page every 10 minutes for 40 minutes. */
function readForFortyMinutes(opened: Opened, queue: Queue, requestId: string): void {
  const read = reader(opened, queue, requestId);
  read();
  for (let page = 0; page < 4; page += 1) {
    minutes(10);
    read();
  }
}

function save({ f, sessions }: Opened, requestId: string) {
  return f.store.saveReportSummary({
    requestId,
    title: "Week",
    executiveSummary: "Fictional week.",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: sessions.slice(0, 1),
    generatedByAgent: "test",
    promptVersion: "1",
  });
}

const fill = ({ f, sessions }: Opened, requestId: string, index: number) =>
  f.store.applyMetadataBackfill({
    requestId,
    updates: [{ sessionId: sessions[index]!, verification: { status: "passed" } }],
  });

describe("an Agent that pages for longer than the timeout", () => {
  it("saves its report summary", () => {
    const opened = open();
    const id = REPORT.create(opened);
    readForFortyMinutes(opened, REPORT, id);
    const claimed = row(opened, REPORT, id).read_revision;

    expect(save(opened, id).outcome).toBe("report_summary_saved");
    expect(row(opened, REPORT, id).read_revision).toBe(claimed);
  });

  it("keeps the revision it first read its sources at", () => {
    const opened = open();
    const id = REPORT.create(opened);
    REPORT.read(opened, id);
    const claimed = row(opened, REPORT, id).read_revision;
    opened.f.finalize(opened.owner, "later", { completedAt: "2026-02-28T09:00:00.000Z", files: [] });
    minutes(10);
    REPORT.read(opened, id);

    expect(row(opened, REPORT, id).read_revision).toBe(claimed);
  });

  it("leaves a completed report request completed, however it is read", () => {
    const opened = open();
    const id = REPORT.create(opened);
    REPORT.read(opened, id);
    save(opened, id);
    const completed = row(opened, REPORT, id);
    minutes(10);

    expect(REPORT.read(opened, id).outcome).toBe("report_context");
    expect(row(opened, REPORT, id)).toEqual(completed);
  });

  it("applies its backfill", () => {
    const opened = open();
    const id = BACKFILL.create(opened);
    readForFortyMinutes(opened, BACKFILL, id);

    expect(fill(opened, id, 0)).toMatchObject({ outcome: "backfill_applied", request: { status: "processing" } });
  });
});

describe("a write into a request", () => {
  it("counts for a metadata backfill, batch after batch", () => {
    const opened = open();
    const id = BACKFILL.create(opened);
    BACKFILL.read(opened, id);
    for (let batch = 0; batch < 3; batch += 1) {
      minutes(29);
      expect(fill(opened, id, batch)).toMatchObject({ request: { status: "processing" } });
    }

    expect(row(opened, BACKFILL, id).started_at).toBe(new Date().toISOString());
  });

  it("counts for an Agent review, verdict after verdict", () => {
    const opened = open();
    const id = REVIEW.create(opened);
    const page = opened.f.store.getAgentReviewContext({ requestId: id });
    if (page.outcome !== "agent_review_context") throw new Error(page.outcome);
    minutes(29);
    const submitted = opened.f.store.submitAgentReviewVerdicts(
      asRead(opened.f.store, {
        requestId: id,
        idempotencyKey: "one",
        verdicts: [{ itemKind: "decision", itemId: page.items[0]!.id, verdict: "confirm", reason: "Seen." }],
      }),
    );
    expect(submitted).toMatchObject({ outcome: "agent_review_verdicts_submitted", request: { status: "processing" } });

    minutes(29);
    REVIEW.list(opened);
    expect(row(opened, REVIEW, id).status).toBe("processing");
  });

  it("leaves the items an Agent review read before the write as they were read", () => {
    const opened = open();
    const id = REVIEW.create(opened);
    const page = opened.f.store.getAgentReviewContext({ requestId: id });
    if (page.outcome !== "agent_review_context") throw new Error(page.outcome);
    minutes(1);
    const itemReads = capture(opened.f.db, /agent_review_request_items WHERE request_id = \? AND item_id IN/, () => {
      opened.f.store.submitAgentReviewVerdicts(
        asRead(opened.f.store, {
          requestId: id,
          idempotencyKey: "one",
          verdicts: [{ itemKind: "decision", itemId: page.items[0]!.id, verdict: "confirm", reason: "Seen." }],
        }),
      );
    });

    expect(itemReads).toHaveLength(1);
  });

  it("still reaches a failed backfill request, which answers what is left of it", () => {
    const opened = open();
    const id = BACKFILL.create(opened);
    BACKFILL.read(opened, id);
    minutes(31);

    const applied = fill(opened, id, 0);

    expect(applied).toMatchObject({ outcome: "backfill_applied", request: { status: "failed" } });
    expect((applied as { remainingItems?: unknown[] }).remainingItems).toHaveLength(SESSIONS - 1);
  });
});
