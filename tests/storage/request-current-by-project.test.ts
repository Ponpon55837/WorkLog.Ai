// A read by project answers as a read by id of the project's current request: the open one, or else the newest one
// when that one is in progress on another computer.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { requestStatuses } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyProject } from "../helpers/every-project.js";
import { observeReads } from "../helpers/observe-reads.js";
import { insertShared } from "../helpers/shared-request.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

interface Kind {
  table: string;
  none: string;
  context: string;
  /** How many index seeks find a project's newest request. */
  seeks: number;
  /** The walks of that seek whose rows may end their index: one count of its items, or a cleanup's two. */
  walks: number;
  /** Which of two requests of one time is newer: the greater id, or for a cleanup the one received later, as listed. */
  tie: string;
  make(store: WorkIntelligenceStore, root: string): string;
  byProject(store: WorkIntelligenceStore, root: string): Answer;
  byId(store: WorkIntelligenceStore, requestId: string): Answer;
}
interface Answer {
  outcome: string;
  request?: { id?: string; status: string };
  reason?: string;
}

function made(result: object): string {
  if (!("request" in result)) throw new Error(JSON.stringify(result));
  return (result.request as { id: string }).id;
}

const KINDS: Record<string, Kind> = {
  "Agent review": {
    table: "agent_review_requests",
    none: "not_found",
    context: "agent_review_context",
    seeks: 1,
    walks: 1,
    tie: "z-received-first",
    make: (store, projectRoot) => made(store.requestAgentReview({ projectRoot })),
    byProject: (store, projectRoot) => store.getAgentReviewContext({ projectRoot }),
    byId: (store, requestId) => store.getAgentReviewContext({ requestId }),
  },
  "outstanding cleanup": {
    table: "outstanding_cleanup_requests",
    none: "no_open_request",
    context: "outstanding_cleanup_context",
    seeks: 1,
    walks: 2,
    tie: "a-received-second",
    make: (store, projectRoot) => made(store.requestOutstandingCleanup({ projectRoot })),
    byProject: (store, projectRoot) => store.getOutstandingCleanupContext({ projectRoot }),
    byId: (store, requestId) => store.getOutstandingCleanupContext({ requestId }),
  },
  "Knowledge candidate": {
    table: "knowledge_candidate_requests",
    none: "not_found",
    context: "knowledge_candidate_context",
    seeks: requestStatuses("knowledge_candidate_requests").length,
    walks: 1,
    tie: "z-received-first",
    make: (store, projectRoot) => made(store.requestKnowledgeCandidates(projectRoot)),
    byProject: (store, projectRoot) => store.getKnowledgeCandidateContext({ projectRoot }),
    byId: (store, requestId) => store.getKnowledgeCandidateContext({ requestId }),
  },
};

const [EARLIER, LATER] = ["2030-01-01T09:00:00.000Z", "2030-01-02T09:00:00.000Z"];
const NEWEST_REQUEST = /ORDER BY r\.requested_at DESC, r\.(id|walk_seq) DESC LIMIT 1$/;
let folder: string;
let stores: WorkIntelligenceStore[];

beforeEach(() => {
  folder = makeTemporaryDirectory("wi-current-request-");
  stores = [];
});
afterEach(() => {
  for (const store of stores) store.close();
  rmSync(folder, { recursive: true, force: true });
});

const databaseOf = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

function openStore(name: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(join(folder, `${name}.sqlite`));
  stores.push(store);
  return store;
}

function addProject(store: WorkIntelligenceStore, name: string) {
  const root = join(folder, name);
  mkdirSync(root, { recursive: true });
  const projectId = store.addProject(name, root).id;
  store.updateProject(projectId, { status: "tracked" });
  store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `work-${name}`,
    title: "Fictional Session",
    summary: "Fictional summary.",
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
    workSummary: {
      outcomes: ["Fictional outcome."],
      scope: [],
      verification: [],
      decisions: [{ text: "Fictional choice.", origin: "agent_autonomous" }],
      nextSteps: ["Fictional step."],
    },
  });
  return { root, projectId };
}

/** Adds a request like `requestId`, of the same project, in the given status and time. */
function copy(store: WorkIntelligenceStore, kind: Kind, requestId: string, id: string, status: string, at: string) {
  const db = databaseOf(store);
  const row = db.prepare(`SELECT * FROM ${kind.table} WHERE id = ?`).get(requestId) as object;
  const columns: Record<string, string> = { id, status, requested_at: at };
  if ("idempotency_key" in row) columns.idempotency_key = id;
  insertShared(db, kind.table, [row], columns);
}

function set(store: WorkIntelligenceStore, kind: Kind, requestId: string, status: string, at = EARLIER) {
  databaseOf(store)
    .prepare(`UPDATE ${kind.table} SET status = ?, requested_at = ? WHERE id = ?`)
    .run(status, at, requestId);
}

const statuses = (store: WorkIntelligenceStore, kind: Kind) =>
  databaseOf(store).prepare(`SELECT id, status FROM ${kind.table} ORDER BY id`).all();

function fixture(kind: Kind) {
  const store = openStore("here");
  const project = addProject(store, "orchard");
  return { store, ...project, first: kind.make(store, project.root) };
}

describe.each(Object.entries(KINDS))("the %s request a read by project takes", (_name, kind) => {
  const refused = (id: string) => ({ outcome: "request_not_open", request: { id, status: "elsewhere" } });

  it("is the one in progress elsewhere, answered as by id and left as it was", () => {
    const { store, root, first } = fixture(kind);
    set(store, kind, first, "elsewhere");
    const before = statuses(store, kind);

    const answer = kind.byProject(store, root);

    expect(answer).toMatchObject(refused(first));
    expect(answer).toEqual(kind.byId(store, first));
    expect(statuses(store, kind)).toEqual(before);
  });

  it("is the open one when one is also in progress elsewhere, whichever is newer", () => {
    const { store, root, first } = fixture(kind);
    set(store, kind, first, "pending");
    copy(store, kind, first, "newer-elsewhere", "elsewhere", LATER);

    const answer = kind.byProject(store, root);

    expect(answer).toMatchObject({ outcome: kind.context, request: { id: first } });
  });

  it("is the newer of two elsewhere", () => {
    const { store, root, first } = fixture(kind);
    set(store, kind, first, "elsewhere", LATER);
    copy(store, kind, first, "zz-older", "elsewhere", EARLIER);

    expect(kind.byProject(store, root)).toMatchObject(refused(first));
  });

  it("breaks a tie of two elsewhere at one time", () => {
    const { store, root, first } = fixture(kind);
    set(store, kind, first, "completed");
    copy(store, kind, first, "z-received-first", "elsewhere", LATER);
    copy(store, kind, first, "a-received-second", "elsewhere", LATER);

    expect(kind.byProject(store, root)).toMatchObject(refused(kind.tie));
  });

  it.each(["completed", "cancelled"])("is none when a newer one here is %s", (status) => {
    const { store, root, first } = fixture(kind);
    set(store, kind, first, "elsewhere");
    copy(store, kind, first, "newer", status, LATER);

    expect(kind.byProject(store, root)).toMatchObject({ outcome: kind.none });
  });

  it("is none without a request", () => {
    const store = openStore("here");
    const { root } = addProject(store, "orchard");

    expect(kind.byProject(store, root)).toMatchObject({ outcome: kind.none });
  });

  it("stays behind the project policy", () => {
    const { store, root, projectId, first } = fixture(kind);
    set(store, kind, first, "elsewhere");
    store.updateProject(projectId, { status: "paused" });

    expect(kind.byProject(store, root)).toMatchObject({ outcome: "skipped" });

    store.deleteProject(projectId, "orchard");

    expect(kind.byProject(store, root)).toMatchObject({ outcome: "skipped" });
  });

  it("is found after an import as by id", () => {
    const home = openStore("home");
    const { root, projectId } = addProject(home, "orchard");
    const requestId = kind.make(home, root);
    const away = openStore("away");
    away.importProjectData({ bundle: home.exportProjectData(everyProject(home)), strategy: "merge" });
    away.updateProject(projectId, { status: "tracked" });

    const answer = kind.byProject(away, root);

    expect(answer).toMatchObject(refused(requestId));
    expect(answer).toEqual(kind.byId(away, requestId));
  });

  it("seeks the newest request only when none is open, in steps neither history nor other projects change", () => {
    const { store, root, first } = fixture(kind);
    const seeks = () =>
      observeReads(databaseOf(store), () => kind.byProject(store, root))
        .reads.filter(({ sql }) => NEWEST_REQUEST.test(sql))
        .map(({ vmSteps }) => vmSteps);
    const grow = (from: number, to: number) => {
      for (let n = from; n < to; n += 1)
        copy(store, kind, first, `past-${n}`, "completed", new Date(Date.parse(EARLIER) - n * 1_000).toISOString());
    };

    set(store, kind, first, "pending", LATER);
    expect(seeks()).toEqual([]);

    set(store, kind, first, "elsewhere", LATER);
    grow(0, 2);
    const short = seeks();
    expect(short).toHaveLength(kind.seeks);
    grow(2, 1_000);
    for (let n = 0; n < 40; n += 1) kind.make(store, addProject(store, `other-${n}`).root);

    // One step more or less for each walk whose rows end their index, which a random id decides. The two counts of a
    // cleanup request's items walk one index, so theirs come together.
    const added = seeks().map((steps, at) => Math.abs((steps ?? 0) - (short[at] ?? 0)));
    expect(Math.max(...added)).toBeLessThanOrEqual(kind.walks);
  });
});

describe("a cleanup context read by id", () => {
  const kind = KINDS["outstanding cleanup"]!;

  it.each(["completed", "cancelled"])("still gives the items of a %s request", (status) => {
    const { store, first } = fixture(kind);
    set(store, kind, first, status);

    expect(kind.byId(store, first)).toMatchObject({ outcome: kind.context, request: { status } });
  });
});
