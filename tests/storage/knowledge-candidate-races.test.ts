import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeCandidateInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const SESSIONS = 14;
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
let day = 0;

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2031, 0, (day += 1), 9));
});

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const databaseOf = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

/** Two processes' stores on one file, with an open request and Sessions enough for a next one. */
function twoStores() {
  const parent = realpathSync.native(mkdtempSync(join(tmpdir(), "wi-candidate-races-")));
  directories.push(parent);
  const root = join(parent, "p");
  mkdirSync(root);
  const open = () => {
    const store = new WorkIntelligenceStore(join(parent, "data.db"));
    stores.push(store);
    return store;
  };
  const a = open();
  const projectId = a.addProject("Fictional project", root).id;
  a.updateProject(projectId, { status: "tracked" });
  for (let index = 0; index < SESSIONS; index += 1) {
    vi.setSystemTime(Date.now() + 60_000);
    const result = a.finalizeSession({
      projectRoot: root,
      idempotencyKey: `race-${index}`,
      title: `Session ${index}`,
      summary: `Summary ${index}.`,
      workSummary: { outcomes: [], scope: [], decisions: [`Decided ${index}.`], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
      handoffContent: `# Handoff\n## Gotcha\nFailure ${index} and its fix.`,
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
  }
  const requested = a.requestKnowledgeCandidates(root);
  if (requested.outcome !== "knowledge_candidate_request") throw new Error(requested.outcome);
  const { id: requestId, sourceSessionIds } = requested.request;
  const candidates = (title: string): KnowledgeCandidateInput[] => [
    { sourceSessionId: sourceSessionIds[0]!, kind: "gotcha", title, body: `${title} body.`, rationale: "Reusable." },
  ];
  vi.setSystemTime(Date.now() + 60_000);
  return { a, b: open(), requestId, candidates };
}

/** Runs `other` just before `store` takes its next write lock: after everything read outside the transaction. */
function whenLocking<T>(store: WorkIntelligenceStore, other: () => void, act: () => T): T {
  const db = databaseOf(store);
  const exec = db.exec.bind(db);
  let ran = false;
  db.exec = (sql: string) => {
    if (!ran && /BEGIN IMMEDIATE/i.test(sql)) {
      ran = true;
      other();
    }
    exec(sql);
  };
  try {
    return act();
  } finally {
    delete (db as { exec?: unknown }).exec;
    expect(ran).toBe(true);
  }
}

function stored(store: WorkIntelligenceStore) {
  const db = databaseOf(store);
  return {
    requests: db
      .prepare(
        "SELECT id, status, started_at, completed_at, candidate_count FROM knowledge_candidate_requests ORDER BY id",
      )
      .all(),
    candidates: db.prepare("SELECT id, request_id, title FROM knowledge_candidates ORDER BY id").all(),
  };
}

/** The state after the other process acted; the late action must leave exactly this. */
function race<T>(
  fixture: ReturnType<typeof twoStores>,
  other: (b: WorkIntelligenceStore) => void,
  act: (a: WorkIntelligenceStore) => T,
) {
  let settled: ReturnType<typeof stored> | undefined;
  const answer = whenLocking(
    fixture.a,
    () => {
      other(fixture.b);
      settled = stored(fixture.b);
    },
    () => act(fixture.a),
  );
  expect(stored(fixture.a)).toEqual(settled);
  return { answer, settled: settled! };
}

describe("a candidate request closed by another process", () => {
  it("takes no submission after it was cancelled", () => {
    const fixture = twoStores();
    const { requestId, candidates } = fixture;
    const { answer, settled } = race(
      fixture,
      (b) => expect(b.cancelKnowledgeCandidateRequest(requestId).outcome).toBe("knowledge_candidate_request_cancelled"),
      (a) => a.submitKnowledgeCandidates({ requestId, candidates: candidates("Late") }),
    );
    expect(answer).toMatchObject({ outcome: "request_not_open", request: { id: requestId, status: "cancelled" } });
    expect(settled.candidates).toEqual([]);
    expect(settled.requests).toHaveLength(1);
  });

  it("answers the same submission as a replay of the one that arrived first", () => {
    const fixture = twoStores();
    const { requestId, candidates } = fixture;
    let first: ReturnType<WorkIntelligenceStore["submitKnowledgeCandidates"]> | undefined;
    const { answer, settled } = race(
      fixture,
      (b) => (first = b.submitKnowledgeCandidates({ requestId, candidates: candidates("Same") })),
      (a) => a.submitKnowledgeCandidates({ requestId, candidates: candidates("Same") }),
    );
    if (first?.outcome !== "knowledge_candidates_submitted") throw new Error("Expected the first submission.");
    expect(answer).toMatchObject({
      outcome: "knowledge_candidates_submitted",
      duplicate: true,
      request: { id: requestId, status: "completed" },
      candidates: [{ id: first.candidates[0]!.id }],
    });
    expect(settled.candidates).toHaveLength(1);
  });

  it("refuses another submission once it is completed, and leaves the next request alone", () => {
    const fixture = twoStores();
    const { requestId, candidates } = fixture;
    const { answer, settled } = race(
      fixture,
      (b) =>
        expect(b.submitKnowledgeCandidates({ requestId, candidates: candidates("First") }).outcome).toBe(
          "knowledge_candidates_submitted",
        ),
      (a) => a.submitKnowledgeCandidates({ requestId, candidates: candidates("Second") }),
    );
    expect(answer).toMatchObject({ outcome: "request_not_open", request: { id: requestId, status: "completed" } });
    expect(settled.requests.map((row) => row.status).sort()).toEqual(["completed", "pending"]);
  });

  it.each(["cancelled", "completed"] as const)("is not claimed again after it was %s", (status) => {
    const fixture = twoStores();
    const { requestId, candidates } = fixture;
    const { answer } = race(
      fixture,
      (b) => {
        if (status === "cancelled") b.cancelKnowledgeCandidateRequest(requestId);
        else b.submitKnowledgeCandidates({ requestId, candidates: candidates("First") });
      },
      (a) => a.getKnowledgeCandidateContext({ requestId }),
    );
    expect(answer).toMatchObject({ outcome: "request_not_open", request: { id: requestId, status } });
  });

  it("answers not_found to a claim and a submission once its project was deleted", () => {
    for (const act of ["claim", "submit"] as const) {
      const fixture = twoStores();
      const { requestId, candidates } = fixture;
      const { answer } = race(
        fixture,
        (b) => databaseOf(b).prepare("DELETE FROM knowledge_candidate_requests WHERE id = ?").run(requestId),
        (a) =>
          act === "claim"
            ? a.getKnowledgeCandidateContext({ requestId })
            : a.submitKnowledgeCandidates({ requestId, candidates: candidates("Late") }),
      );
      expect(answer).toMatchObject({ outcome: "not_found", requestId });
    }
  });
});
