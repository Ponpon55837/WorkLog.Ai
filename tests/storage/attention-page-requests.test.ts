import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { attentionPage, everyReminder, shownReminders } from "../helpers/attention-pages.js";
import { answerPage, askPage } from "../helpers/page-request-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const resources: Array<{ store: WorkIntelligenceStore; root: string }> = [];

afterEach(() => {
  for (const { store, root } of resources.splice(0)) {
    store.close();
    rmSync(root, { recursive: true, force: true, maxRetries: 20, retryDelay: 50 });
  }
});

function setup() {
  const root = makeTemporaryDirectory("wi-page-requests-");
  const store = new WorkIntelligenceStore(join(root, "fictional.sqlite"));
  buildProjections(store);
  resources.push({ store, root });
  const track = (name: string) => {
    mkdirSync(join(root, name));
    const project = store.addProject(name, join(root, name));
    store.updateProject(project.id, { status: "tracked" });
    return project;
  };
  const db = (store as unknown as { db: DatabaseSync }).db;
  /** `count` empty pages written later than any request, `request` the time they ask an update at. */
  function fill(projectId: string, prefix: string, count: number, request: string | null = null) {
    db.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 0 WHERE ? > 0 UNION ALL SELECT i + 1 FROM n WHERE i < ? - 1)
       INSERT INTO knowledge_pages (id, project_id, slug, title, question, created_at, updated_at)
       SELECT ? || '-' || i, ?, ? || '-' || i, 'Page ' || i, 'Fictional?',
         '2026-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z' FROM n`,
    ).run(count, count, prefix, projectId, prefix);
    if (request) for (let i = 0; i < count; i += 1) askPage(db, `${prefix}-${i}`, request);
  }
  function page(projectId: string, id: string, request: string | null, updatedAt = "2026-02-01T00:00:00.000Z") {
    db.prepare(
      `INSERT INTO knowledge_pages (id, project_id, slug, title, question, created_at, updated_at)
       VALUES (?, ?, ?, 'Old page', 'Fictional?', '2026-01-01T00:00:00.000Z', ?)`,
    ).run(id, projectId, id, updatedAt);
    if (request) askPage(db, id, request);
  }
  const list = (projectId?: string) => attentionPage(store, { kind: "knowledge_page", projectId, limit: 50 });
  const ids = (projectId?: string) =>
    everyReminder(store, { kind: "knowledge_page", projectId }).map((item) => item.sourceId);
  const projectRoot = (name: string) => join(root, name);
  return { store, db, track, fill, page, list, ids, projectRoot };
}

const REQUESTED = "2026-02-02T00:00:00.000Z";

describe("Knowledge page update requests in the waiting list (#654)", () => {
  for (const newer of [199, 200]) {
    it(`lists a request behind ${newer} newer pages, across projects and in its project`, () => {
      const { track, fill, page, list, ids } = setup();
      const asking = track("asking");
      const busy = track("busy");
      page(asking.id, "old-request", REQUESTED);
      fill(busy.id, "newer", newer);
      expect(ids()).toEqual(["old-request"]);
      expect(ids(asking.id)).toEqual(["old-request"]);
      expect(list().groups[0]).toMatchObject({ state: "complete", total: 1 });
      expect(list().total).toBe(1);

      fill(asking.id, "same", newer);
      expect(ids(asking.id)).toEqual(["old-request"]);
      expect(list(asking.id).groups[0]).toMatchObject({ state: "complete", total: 1 });
    });
  }

  it("pages through every request of a project without repeats or gaps, of equal times the last written first", () => {
    const { db, track, fill, list, ids } = setup();
    const first = track("first");
    const second = track("second");
    fill(first.id, "a", 120, REQUESTED);
    fill(second.id, "b", 130, REQUESTED);
    fill(first.id, "newer", 200);
    const lastFirst = db.prepare(
      `SELECT id FROM knowledge_pages WHERE project_id = ?
         AND id IN (SELECT page_id FROM knowledge_page_update_requests WHERE answered_by IS NULL) ORDER BY walk_seq DESC`,
    );
    const requestsOf = ({ id: project }: { id: string }) => lastFirst.all(project).map(({ id }) => id);
    expect([requestsOf(first).length, requestsOf(second).length]).toEqual([120, 130]);
    for (const project of [first, second]) expect(ids(project.id)).toEqual(requestsOf(project));
    // Of both, a row per project, the one last written to on top.
    expect(ids()).toEqual([...requestsOf(second), ...requestsOf(first)]);
    expect(list()).toMatchObject({ total: 250, items: [{ count: 130 }, { count: 120 }] });
  });

  it("leaves out untracked projects and drops a request once it is handled", () => {
    const { store, db, track, fill, page, ids } = setup();
    const asking = track("asking");
    const busy = track("busy");
    page(asking.id, "old-request", REQUESTED);
    fill(busy.id, "newer", 200);
    store.updateProject(asking.id, { status: "paused" });
    expect(ids()).toEqual([]);
    store.updateProject(asking.id, { status: "tracked" });
    expect(ids()).toEqual(["old-request"]);
    answerPage(db, "old-request");
    expect(ids()).toEqual([]);
  });

  it("hides, snoozes and shows a request behind 200 newer pages", () => {
    const { store, db, track, fill, page, list, ids } = setup();
    const asking = track("asking");
    page(asking.id, "old-request", REQUESTED);
    fill(asking.id, "newer", 200);
    const choose = (action: "hide" | "restore" | "snooze") => {
      const view = action === "restore" ? ("suppressed" as const) : undefined;
      const result = store.getAttention({ kind: "knowledge_page", projectId: asking.id, view });
      if (result.outcome !== "attention") throw new Error(result.outcome);
      const item = shownReminders(result.items)[0]!;
      return store.updateAttentionPreference({
        projectId: asking.id,
        kind: item.kind,
        sourceId: item.sourceId,
        sourceRevision: item.sourceRevision,
        expectedRevision: item.preference!.revision,
        action,
      });
    };
    for (const action of ["hide", "snooze"] as const) {
      expect(choose(action).outcome).toBe("attention_preference");
      expect(ids(asking.id)).toEqual([]);
      expect(list(asking.id).suppressedCount).toBe(1);
      expect(list(asking.id).groups[0]).toMatchObject({ state: "complete", total: 0 });
      expect(choose("restore").outcome).toBe("attention_preference");
      expect(ids(asking.id)).toEqual(["old-request"]);
    }
    choose("hide");
    askPage(db, "old-request", "2026-03-01T00:00:00.000Z");
    expect(ids(asking.id)).toEqual(["old-request"]);
  });

  it("lists a page once when it is requested and its source needs a check, however many newer pages there are", () => {
    const { store, track, fill, list, projectRoot } = setup();
    const asking = track("asking");
    const root = projectRoot("asking");
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
    const cited = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: "cited",
      title: "Fictional cited work",
      summary: "Saved fictional work.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/lamp.ts"],
      verification: { status: "passed" },
    });
    if (cited.outcome !== "finalized") throw new Error(cited.outcome);
    const read = store.getKnowledgePageContext({ projectRoot: root, slug: "architecture" });
    if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
    store.saveKnowledgePage({
      projectRoot: root,
      slug: "architecture",
      idempotencyKey: "page",
      reviewToken: read.reviewToken,
      sections: [{ heading: "Lamp", content: "The lamp turns.", sourceSessionIds: [cited.session.id] }],
    });
    store.setSessionVoid({ sessionId: cited.session.id, voided: true, reason: "Fictional void" });
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "architecture" });
    const agentSlugs = () => {
      const context = store.getContext(root);
      if (!("pendingRequests" in context)) throw new Error(context.outcome);
      return context.pendingRequests.knowledgePages?.map((page) => page.slug);
    };
    const before = list(asking.id);
    expect(before.items.map((item) => item.reason)).toEqual(["requested"]);
    expect(agentSlugs()).toEqual(["architecture"]);

    fill(asking.id, "newer", 200);
    const behind = list(asking.id);
    expect(shownReminders(behind.items).map((item) => [item.target.slug, item.reason])).toEqual([
      ["architecture", "requested"],
    ]);
    expect(shownReminders(behind.items)[0]!.sourceRevision).toBe(shownReminders(before.items)[0]!.sourceRevision);
    expect(behind.total).toBe(1);
    expect(agentSlugs()).toEqual(["architecture"]);
  });

  it("matches filtering every page, over random data", () => {
    const { store, db, track, list, ids } = setup();
    const projects = [track("one"), track("two"), track("three")];
    let seed = 654;
    const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
    const insert = db.prepare(
      `INSERT INTO knowledge_pages (id, project_id, slug, title, question, created_at, updated_at)
       VALUES (?, ?, ?, 'Page', 'Fictional?', '2026-01-01T00:00:00.000Z', ?)`,
    );
    const day = (value: number) => new Date(Date.UTC(2026, 0, 1) + value * 86_400_000).toISOString();
    for (let round = 0; round < 320; round += 1) {
      for (const project of projects) store.updateProject(project.id, { status: random(4) ? "tracked" : "paused" });
      db.exec("BEGIN; DELETE FROM knowledge_pages;");
      // Few and many pages, few and many requests.
      const total = round % 8 === 0 ? 195 + random(30) : random(12);
      const share = random(4);
      for (let index = 0; index < total; index += 1) {
        const id = `p-${round}-${index}`;
        insert.run(id, projects[random(3)]!.id, `p-${index}`, day(random(5)));
        // None, one or two that wait, and some already answered.
        for (let asked = share && random(4) < share ? 1 + random(2) : 0; asked > 0; asked -= 1)
          askPage(db, id, day(random(3)));
        if (random(4) === 0) answerPage(db, id);
      }
      db.exec("COMMIT");
      // A read applies one slice of the queue; what is left makes the group `pending`, which is not tested here.
      buildProjections(store);
      const scope = random(2) ? projects[random(3)]!.id : undefined;
      if (scope && store.getAttention({ projectId: scope }).outcome !== "attention") continue;
      const truth = db
        .prepare(
          `SELECT k.id, (SELECT MAX(requested_at) FROM knowledge_page_update_requests q
             WHERE q.page_id = k.id AND q.answered_by IS NULL) AS requested FROM knowledge_pages k
           JOIN projects p ON p.id = k.project_id AND p.status = 'tracked'
           WHERE ?1 IS NULL OR k.project_id = ?1 ORDER BY k.updated_at DESC, k.id DESC`,
        )
        .all(scope ?? null) as Array<{ id: string; requested: string | null }>;
      // An empty page without a request has no reason to be listed.
      const expected = truth.filter((row) => row.requested).map((row) => row.id);
      const found = ids(scope);
      expect([...found].sort(), `round ${round}`).toEqual([...expected].sort());
      const result = list(scope);
      expect(result.total, `round ${round}`).toBe(expected.length);
      expect(result.groups[0], `round ${round}`).toMatchObject({ state: "complete", total: expected.length });
    }
  });
});
