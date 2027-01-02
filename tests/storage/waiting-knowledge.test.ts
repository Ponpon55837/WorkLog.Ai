import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AttentionItem, PutAwayRecord, WaitingList } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { everyReminder } from "../helpers/attention-pages.js";
import { buildProjections } from "../helpers/build-projections.js";
import { holdClock } from "../helpers/held-clock.js";
import { withholdStaleness } from "../helpers/staleness-pending.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Project = { id: string; root: string };

const WEEK = 7 * 86_400_000;

let root: string;
let store: WorkIntelligenceStore;
let first: Project;
let second: Project;

beforeEach(() => {
  holdClock();
  vi.setSystemTime(Date.UTC(2031, 2, 4, 12));
  root = makeTemporaryDirectory("wi-waiting-");
  store = new WorkIntelligenceStore(join(root, "fictional.sqlite"));
  buildProjections(store);
  first = addProject("quarry");
  second = addProject("lagoon");
});
afterEach(() => {
  vi.useRealTimers();
  store.close();
  rmSync(root, { recursive: true, force: true });
});

function addProject(name: string): Project {
  const folder = join(root, name);
  mkdirSync(folder);
  const { id } = store.addProject(`Fictional ${name}`, folder);
  store.updateProject(id, { status: "tracked" });
  return { id, root: folder };
}

function finalize(project: Project, key: string, work: { decisions?: number; files?: string[]; against?: string[] }) {
  vi.setSystemTime(Date.now() + 60_000);
  const saved = store.finalizeSession({
    projectRoot: project.root,
    idempotencyKey: key,
    title: `Fictional ${key}`,
    summary: "Fictional work.",
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: Array.from({ length: work.decisions ?? 0 }, (_, index) => ({
        text: `Decision ${key}-${index}`,
        origin: "agent_autonomous" as const,
      })),
      verification: [],
      nextSteps: [],
    },
    changedFiles: work.files ?? [],
    contradictedKnowledgeIds: work.against ?? [],
  });
  if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  return saved.session.id;
}

function record(project: Project, key: string, more: { appliesTo?: string[]; supersedesId?: string } = {}): string {
  const saved = store.recordKnowledge(
    {
      projectRoot: project.root,
      idempotencyKey: key,
      kind: "gotcha",
      title: `Rule ${key}`,
      body: `Fictional rule ${key}.`,
      ...more,
    },
    "agent",
  );
  if (saved.outcome !== "knowledge_recorded") throw new Error(saved.outcome);
  return saved.knowledge.id;
}

function propose({ id }: Project, count: number): void {
  store.databaseHandle
    .prepare(
      `INSERT INTO knowledge_candidate_requests (id, project_id, status, requested_at, completed_at)
       VALUES (?, ?, 'completed', '2031-03-01T00:00:00.000Z', '2031-03-01T00:00:00.000Z')`,
    )
    .run(`request-${id}`, id);
  const add = store.databaseHandle.prepare(
    `INSERT INTO knowledge_candidates (id, request_id, project_id, kind, title, body, rationale, status, created_at)
     VALUES (?, ?, ?, 'gotcha', 'Fictional candidate', 'Fictional.', 'Fictional.', 'proposed', '2031-03-01T00:00:00.000Z')`,
  );
  for (let index = 0; index < count; index += 1) add.run(`candidate-${id}-${index}`, `request-${id}`, id);
}

function choose(item: AttentionItem, action: "hide" | "snooze" | "restore"): void {
  store.updateAttentionPreference({
    projectId: item.projectId!,
    kind: item.kind,
    sourceId: item.sourceId,
    sourceRevision: item.sourceRevision,
    expectedRevision: item.preference!.revision,
    action,
  });
}

const byId = (a: { id: string }, b: { id: string }) => (a.id < b.id ? -1 : 1);

/** What the lists of the tab hold, read page by page, and which of it the list of what is put away has, with its state. */
function told(projectId?: string) {
  const projectRoot = [first, second].find(({ id }) => id === projectId)?.root;
  const away = new Map(
    everyReminder(store, { projectId, view: "suppressed" }).map(({ sourceId: id, preference }) => {
      const { state, snoozedUntil } = preference!;
      return [id, { id, state, ...(snoozedUntil ? { snoozedUntil } : {}) }];
    }),
  );
  const list = (ids: readonly string[]) => ({
    listed: ids.length,
    putAway: ids.flatMap((id) => away.get(id) ?? []).sort(byId),
  });
  const decisions = store.listSessionDecisions({ projectRoot, limit: 200 });
  const candidates = store.listKnowledgeCandidates({ projectRoot, limit: 200 });
  const stale = store.searchKnowledge({ projectId, status: "active", possiblyStale: true, pageSize: 200 });
  if (!("items" in decisions && "items" in candidates && "items" in stale)) throw new Error("Expected the lists.");
  const lists = {
    decisions: list(decisions.items.map(({ id }) => id)),
    candidates: list(candidates.items.map(({ id }) => id)),
    stale: list(stale.items.map(({ id }) => id)),
  };
  const total = Object.values(lists).reduce((sum, { listed, putAway }) => sum + listed - putAway.length, 0);
  return { outcome: "waiting_knowledge", total, ...lists };
}

/** The answer, with what is put away in the order of `told`. */
function answered(projectId?: string) {
  const answer = store.getWaitingKnowledge(projectId);
  if (answer.outcome === "skipped") throw new Error("Expected a tracked project.");
  const ordered = ({ listed, putAway }: WaitingList) => ({ listed, putAway: [...putAway].sort(byId) });
  const { decisions, candidates, stale } = answer;
  return {
    ...answer,
    decisions: ordered(decisions),
    candidates: ordered(candidates),
    ...(stale ? { stale: ordered(stale) } : {}),
  };
}

function expectAsTold(): void {
  for (const projectId of [undefined, first.id, second.id]) expect(answered(projectId)).toEqual(told(projectId));
}

/** Any `count` records put away. */
const some = (count: number): PutAwayRecord[] =>
  Array.from({ length: count }, () => expect.anything() as PutAwayRecord);

const reminders = (kind: AttentionItem["kind"], projectId?: string) => everyReminder(store, { kind, projectId });

/** Two projects with decisions, candidates, Knowledge later work changed, Knowledge in contradiction, and a fork. */
function seed(): { forked: string } {
  for (const project of [first, second]) {
    const rules = ["a", "b", "c"].map((key) =>
      record(project, `${key}-${project.id}`, { appliesTo: [`src/${key}.ts`] }),
    );
    const doubted = record(project, `d-${project.id}`);
    finalize(project, `files-${project.id}`, { files: ["src/a.ts", "src/b.ts"], decisions: 3 });
    finalize(project, `against-${project.id}`, { against: [doubted, rules[2]!], decisions: 1 });
    propose(project, 2);
  }
  const forked = record(first, "forked");
  const branches = ["x", "y"].map((key) => record(first, key, { supersedesId: forked }));
  expect(branches).toHaveLength(2);
  return { forked };
}

describe("what waits in 工作知識", () => {
  it("is every record the tab lists without those put away, of one project and of all", () => {
    seed();
    expect(store.getWaitingKnowledge()).toEqual({
      outcome: "waiting_knowledge",
      total: 20,
      decisions: { listed: 8, putAway: [] },
      candidates: { listed: 4, putAway: [] },
      stale: { listed: 8, putAway: [] },
    });
    expectAsTold();

    choose(reminders("decision", first.id)[1]!, "hide");
    choose(reminders("decision", second.id)[0]!, "snooze");
    for (const reason of ["stale", "review"])
      choose(
        reminders("knowledge", first.id).find((item) => item.reason === reason)!,
        "hide",
      );
    expect(store.getWaitingKnowledge()).toMatchObject({
      total: 16,
      decisions: { listed: 8, putAway: some(2) },
      stale: { listed: 8, putAway: some(2) },
    });
    expect(store.getWaitingKnowledge(second.id)).toMatchObject({
      total: 9,
      decisions: { listed: 4, putAway: some(1) },
    });
    expectAsTold();
  });

  it("counts a record again once its snooze ends, it is brought back, or something new is told of it", () => {
    seed();
    choose(reminders("decision", first.id)[0]!, "snooze");
    const stale = reminders("knowledge", first.id).find((item) => item.reason === "stale")!;
    choose(stale, "hide");
    choose(reminders("decision", second.id)[0]!, "hide");
    expect(store.getWaitingKnowledge()).toMatchObject({ total: 17 });

    // Another Session changes what the hidden rule covers.
    finalize(first, "again", { files: ["src/a.ts", "src/b.ts"] });
    expect(store.getWaitingKnowledge()).toMatchObject({ total: 18, stale: { listed: 8, putAway: [] } });
    expectAsTold();
    vi.setSystemTime(Date.now() + WEEK);
    expect(store.getWaitingKnowledge()).toMatchObject({ total: 19, decisions: { listed: 8, putAway: some(1) } });
    expectAsTold();
    choose(everyReminder(store, { view: "suppressed", kind: "decision" })[0]!, "restore");
    expect(store.getWaitingKnowledge()).toMatchObject({ total: 20 });
    expectAsTold();
  });

  it("takes nothing off for a record that is put away and no longer listed, or for a fork outside the list", () => {
    const { forked } = seed();
    const fork = reminders("knowledge", first.id).find((item) => item.reason === "forked")!;
    expect(fork.sourceId).toBe(forked);
    choose(fork, "hide");
    expect(store.getWaitingKnowledge()).toMatchObject({ total: 20, stale: { listed: 8, putAway: [] } });
    // In doubt itself: the fork has its one reminder, which is put away.
    store.databaseHandle.prepare("UPDATE knowledge SET status = 'active' WHERE id = ?").run(forked);
    finalize(first, "doubt", { against: [forked] });
    expectAsTold();

    const answered = reminders("decision", second.id)[0]!;
    choose(answered, "hide");
    store.reviewSessionDecision({
      projectRoot: second.root,
      decisionId: answered.sourceId,
      reviewStatus: "confirmed",
    });
    expect(store.getWaitingKnowledge(second.id)).toMatchObject({ decisions: { listed: 3, putAway: [] } });
    expectAsTold();
    const session = reminders("decision", first.id)[0]!;
    choose(session, "hide");
    store.updateProject(first.id, { status: "paused" });
    expect(store.getWaitingKnowledge()).toMatchObject({ total: 9 });
    expect(store.getWaitingKnowledge(first.id)).toMatchObject({ outcome: "skipped", projectId: first.id });
    expect(store.getWaitingKnowledge()).toEqual(told());
  });

  it("gives no total while it is not known how much Knowledge is out of date", () => {
    seed();
    const tellAgain = withholdStaleness(store.databaseHandle);
    const answer = store.getWaitingKnowledge();
    expect(answer).toEqual({
      outcome: "waiting_knowledge",
      decisions: { listed: 8, putAway: [] },
      candidates: { listed: 4, putAway: [] },
      completeness: { state: "pending", projection: "session_paths", reason: "newer_version" },
    });
    tellAgain();
    expect(store.getWaitingKnowledge()).toMatchObject({ total: 20 });
  });

  it("says the total is not known while one item's paths cannot be read", () => {
    seed();
    store.databaseHandle
      .prepare("UPDATE knowledge SET applies_to_json = '[5' WHERE id = (SELECT MIN(id) FROM knowledge)")
      .run();
    buildProjections(store);
    const answer = store.getWaitingKnowledge();
    expect(answer).toMatchObject({ completeness: { state: "pending", reason: "skipped" } });
    expect(answer).not.toHaveProperty("total");
  });

  it("compares what is put away once per write, and still sees a snooze end without one", () => {
    seed();
    choose(reminders("decision", first.id)[0]!, "snooze");
    const read = () => withReadProbe(store.databaseHandle, () => store.getWaitingKnowledge());
    const before = read();
    const again = read();
    expect(again.value).toEqual(before.value);
    expect(again.value).toMatchObject({ total: 19, decisions: { putAway: some(1) } });
    expect(again.totals.rows).toBeLessThan(before.totals.rows);

    vi.setSystemTime(Date.now() + WEEK);
    expect(read().value).toMatchObject({ total: 20, decisions: { putAway: [] } });
    expectAsTold();
  });

  it("reads the same rows for each record put away, whether one, a page, one more or all are", () => {
    for (let index = 0; index < 6; index += 1) finalize(first, `many-${index}`, { decisions: 20 });
    buildProjections(store);
    const waiting = reminders("decision");
    const rows = () => withReadProbe(store.databaseHandle, () => store.getWaitingKnowledge()).totals.rows;
    const read: Record<number, number> = {};
    for (const [index, item] of waiting.entries()) {
      choose(item, "hide");
      if ([1, 50, 51, 120].includes(index + 1)) read[index + 1] = rows();
    }
    expect(store.getWaitingKnowledge()).toMatchObject({ total: 0, decisions: { listed: 120, putAway: some(120) } });
    const each = (read[120]! - read[1]!) / 119;
    expect(read[50]! - read[1]!).toBe(49 * each);
    expect(read[51]! - read[50]!).toBe(each);
  });
});
