import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport, SessionLinkRelation } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { at, fixture } from "../helpers/repro-fixture.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

interface LinkRow {
  id: string;
  session_id: string;
  related_session_id: string;
  relation: string;
  removed_at: string | null;
  changed_at: string | null;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
});

afterEach(() => {
  vi.useRealTimers();
});

function tick(): void {
  vi.setSystemTime(Date.now() + 60_000);
}

function links(db: DatabaseSync): LinkRow[] {
  return db
    .prepare(
      "SELECT id, session_id, related_session_id, relation, removed_at, changed_at FROM session_links ORDER BY id",
    )
    .all() as unknown as LinkRow[];
}

function link(store: WorkIntelligenceStore, later: string, earlier: string, relation: SessionLinkRelation): void {
  tick();
  const result = store.linkSessions({ sessionId: later, relatedSessionId: earlier, relation, linked: true }, "agent");
  if (result.outcome !== "session_link_updated") throw new Error(`Expected a link, got ${result.outcome}.`);
}

function unlink(store: WorkIntelligenceStore, later: string, earlier: string): void {
  tick();
  const result = store.linkSessions(
    {
      sessionId: later,
      relatedSessionId: earlier,
      relation: "related",
      linked: false,
    },
    "agent",
  );
  if (result.outcome !== "session_link_updated") throw new Error(`Expected an unlink, got ${result.outcome}.`);
}

/** Two Sessions in different projects with no shared file, so only the link connects them. */
function linkedPair() {
  const f = fixture();
  const first = f.project("first");
  const second = f.project("second");
  const earlier = f.finalize(first, "earlier", { completedAt: at(1), files: ["src/shared.ts", "src/first.ts"] });
  const later = f.finalize(second, "later", { completedAt: at(2), files: ["src/second.ts"] });
  link(f.store, later, earlier, "continues");
  return { f, first, second, earlier, later };
}

describe("removing a Session link", () => {
  it("keeps the row as removed, and no reader shows the link", () => {
    const { f, first, earlier, later } = linkedPair();
    const sibling = f.finalize(first, "sibling", { completedAt: at(3), files: ["src/shared.ts"] });
    link(f.store, sibling, earlier, "related");
    const edgeCount = () =>
      (
        f.store.getGraph({ limit: 200, maxNodes: 500, maxEdges: 1_000 }) as unknown as {
          edges: Array<{ kind: string }>;
        }
      ).edges.filter((edge) => edge.kind === "session_link").length;
    const path = () => f.store.getGraphPath({ from: `session:${later}`, to: `session:${earlier}` });
    const timelineLinks = () => {
      const timeline = f.store.getTimeline({ from: at(0).slice(0, 10), to: at(5).slice(0, 10) });
      return timeline.outcome === "timeline" ? timeline.links.length : -1;
    };
    const relatedIds = () => f.store.getRelatedWork(sibling).items.map((item) => item.id);
    buildProjections(f.store);
    expect(edgeCount()).toBe(2);
    expect(path()).toMatchObject({ found: true });
    expect(timelineLinks()).toBe(2);
    expect(relatedIds()).not.toContain(earlier);

    unlink(f.store, later, earlier);
    unlink(f.store, sibling, earlier);

    expect(links(f.db).map((row) => row.removed_at !== null)).toEqual([true, true]);
    expect(f.store.getSessionDetail(later)?.links.items ?? []).toEqual([]);
    expect(f.store.getSessionDetail(earlier)?.links.items ?? []).toEqual([]);
    expect(edgeCount()).toBe(0);
    expect(path()).toMatchObject({ found: false });
    expect(timelineLinks()).toBe(0);
    expect(relatedIds()).toContain(earlier);
  });

  it("reports a second unlink as a duplicate", () => {
    const { f, earlier, later } = linkedPair();
    unlink(f.store, later, earlier);
    const again = f.store.linkSessions(
      {
        sessionId: later,
        relatedSessionId: earlier,
        relation: "related",
        linked: false,
      },
      "agent",
    );
    expect(again).toMatchObject({ outcome: "session_link_updated", duplicate: true });
  });

  it("revives the same row with the new relation when the pair is linked again", () => {
    const { f, earlier, later } = linkedPair();
    const [original] = links(f.db);
    unlink(f.store, later, earlier);

    link(f.store, later, earlier, "related");

    expect(links(f.db)).toEqual([
      expect.objectContaining({
        id: original!.id,
        relation: "related",
        removed_at: null,
        changed_at: expect.any(String),
      }),
    ]);
    expect(f.store.getSessionDetail(later)?.links.items).toMatchObject([{ sessionId: earlier, relation: "related" }]);
  });

  it("turns the pair's one row around when it is linked the other way", () => {
    const { f, earlier, later } = linkedPair();
    const [original] = links(f.db);

    link(f.store, earlier, later, "related");

    expect(links(f.db)).toEqual([
      expect.objectContaining({
        id: original!.id,
        session_id: earlier,
        related_session_id: later,
        relation: "related",
        removed_at: null,
      }),
    ]);
    expect(f.store.getSessionDetail(later)?.links.items).toHaveLength(1);
  });

  it("does not let a finalize that reports the same continuation bring a removed link back, and warns", () => {
    const f = fixture();
    const owner = f.project("continuation");
    const earlier = f.finalize(owner, "parent", { completedAt: at(1), files: ["src/a.ts"] });
    const start = (status: "in_progress" | "passed") =>
      f.store.finalizeSession({
        projectRoot: owner.root,
        idempotencyKey: "child",
        title: "Child",
        summary: status === "in_progress" ? "Started." : "Finished.",
        parentSessionId: earlier,
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: ["src/b.ts"],
        verification: { status },
      });
    const started = start("in_progress");
    if (started.outcome !== "finalized") throw new Error("Expected a start record.");
    expect(links(f.db)).toHaveLength(1);
    unlink(f.store, started.session.id, earlier);

    tick();
    const finished = start("passed");
    if (finished.outcome !== "finalized") throw new Error("Expected a finalized Session.");

    expect(finished.referenceWarnings).toEqual([{ id: earlier, list: "parentSessionId", code: "removed_by_person" }]);
    expect(links(f.db)).toEqual([expect.objectContaining({ removed_at: expect.any(String) })]);
    expect(f.store.getSessionDetail(started.session.id)?.links.items ?? []).toEqual([]);
  });

  it("does not let a finalize bring back a link a person removed in the other direction", () => {
    const f = fixture();
    const owner = f.project("other-direction");
    const finish = (status: "in_progress" | "passed", relatedSessionIds: string[] = []) =>
      f.store.finalizeSession({
        projectRoot: owner.root,
        idempotencyKey: "open",
        title: "Open",
        summary: status === "in_progress" ? "Started." : "Finished.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: ["src/open.ts"],
        verification: { status },
        relatedSessionIds,
      });
    const started = finish("in_progress");
    if (started.outcome !== "finalized") throw new Error("Expected a start record.");
    const other = f.finalize(owner, "other", { completedAt: at(1), files: ["src/other.ts"] });
    link(f.store, other, started.session.id, "related");
    unlink(f.store, other, started.session.id);

    tick();
    const finished = finish("passed", [other]);

    expect(finished).toMatchObject({
      referenceWarnings: [{ id: other, list: "relatedSessionIds", code: "removed_by_person" }],
    });
    expect(links(f.db)).toEqual([expect.objectContaining({ session_id: other, removed_at: expect.any(String) })]);
  });

  it("deletes a Session that has a removed link and counts the row", () => {
    const directory = makeTemporaryDirectory("wi-link-deletion-");
    const store = new WorkIntelligenceStore(join(directory, "work.sqlite"));
    try {
      const root = join(directory, "project");
      mkdirSync(root);
      const project = store.addProject("Link deletion", root);
      store.updateProject(project.id, { status: "tracked" });
      const finalize = (key: string, completedAt: string) => {
        const result = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: key,
          title: key,
          summary: `${key}.`,
          completedAt,
          changedFiles: [`src/${key}.ts`],
          verification: { status: "passed" },
        });
        if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
        return result.session.id;
      };
      const earlier = finalize("earlier", at(1));
      const later = finalize("later", at(2));
      link(store, later, earlier, "continues");
      unlink(store, later, earlier);
      store.setSessionVoid({ sessionId: later, voided: true, reason: "Recorded as a test." });

      expect(store.deleteSession(later)).toMatchObject({
        outcome: "session_deleted",
        deletedCounts: { sessionLinks: 1 },
      });
      expect(store.getSessionDetail(earlier)?.links.items ?? []).toEqual([]);
    } finally {
      store.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });
});

describe("a removed Session link across computers", () => {
  function pair(path: (typeof IMPORT_PATHS)[number]) {
    const a = fixture();
    const b = fixture();
    const owner = a.project("shared");
    const rootOnB = `${owner.root}-on-b`;
    mkdirSync(rootOnB);
    const earlier = a.finalize(owner, "earlier", { completedAt: at(1), files: ["src/a.ts"] });
    const later = a.finalize(owner, "later", { completedAt: at(2), files: ["src/b.ts"] });
    link(a.store, later, earlier, "continues");
    tick();
    importThrough(path, b.store, exportOf(a.store, owner.id), { remap: [{ from: owner.root, to: rootOnB }] });
    b.store.updateProject(owner.id, { status: "tracked" });
    const toA = (strategy: "merge" | "newer-wins" = "newer-wins", bundle = exportOf(b.store, owner.id)) =>
      importThrough(path, a.store, bundle, { remap: [{ from: rootOnB, to: owner.root }], strategy });
    const toB = () =>
      importThrough(path, b.store, exportOf(a.store, owner.id), {
        remap: [{ from: owner.root, to: rootOnB }],
        strategy: "newer-wins",
      });
    return { a, b, owner, earlier, later, toA, toB };
  }

  function exportOf(store: WorkIntelligenceStore, projectId: string): ProjectDataExport {
    return store.exportProjectData({ projectIds: [projectId] });
  }

  it.each(IMPORT_PATHS)("stays removed on A and becomes removed on B (%s path)", (path) => {
    const { a, b, earlier, later, toA, toB } = pair(path);
    unlink(a.store, later, earlier);
    tick();

    toA();
    expect(a.store.getSessionDetail(later)?.links.items ?? []).toEqual([]);

    toB();
    expect(links(b.db)).toEqual([expect.objectContaining({ removed_at: links(a.db)[0]!.removed_at })]);
    expect(b.store.getSessionDetail(later)?.links.items ?? []).toEqual([]);
  });

  it.each(IMPORT_PATHS)("takes the later relink from B on both computers (%s path)", (path) => {
    const { a, b, earlier, later, toA, toB } = pair(path);
    unlink(a.store, later, earlier);
    toB();
    link(b.store, later, earlier, "related");
    tick();

    toA();
    toB();

    for (const machine of [a, b]) {
      expect(machine.store.getSessionDetail(later)?.links.items).toMatchObject([
        { sessionId: earlier, relation: "related" },
      ]);
    }
  });

  it.each(IMPORT_PATHS)("lists a removal on A and a relink on B made without knowing each other (%s path)", (path) => {
    const { a, b, earlier, later, toA, toB } = pair(path);
    unlink(a.store, later, earlier);
    link(b.store, later, earlier, "related");
    tick();

    for (const { asked, conflicts } of [toA(), toB()]) {
      expect(asked).toMatchObject([{ table: "session_links", origin: "both_changed" }]);
      expect(conflicts).toMatchObject({ session_links: 0 });
    }
    expect(a.store.getSessionDetail(later)?.links.items ?? []).toEqual([]);
    expect(b.store.getSessionDetail(later)?.links.items).toMatchObject([{ sessionId: earlier, relation: "related" }]);
  });

  it.each(IMPORT_PATHS)("lets a removal win a tie with a live copy, in either direction (%s path)", (path) => {
    const { a, b, owner, earlier, later, toA } = pair(path);
    unlink(a.store, later, earlier);
    const removedAt = links(a.db)[0]!.removed_at;
    b.db.prepare("UPDATE session_links SET changed_at = ?").run(removedAt);

    toA("merge");
    expect(links(a.db)[0]?.removed_at).toBe(removedAt);

    const rootOnB = b.store.listProjects()[0]!.rootPath;
    importThrough(path, b.store, exportOf(a.store, owner.id), { remap: [{ from: owner.root, to: rootOnB }] });
    expect(links(b.db)[0]?.removed_at).toBe(removedAt);
  });

  it.each(IMPORT_PATHS)("revives nothing from a file written before this change (%s path)", (path) => {
    const { a, b, owner, earlier, later, toA } = pair(path);
    unlink(a.store, later, earlier);
    const legacy = exportOf(b.store, owner.id);
    legacy.formatVersion = 1;
    for (const row of legacy.tables.session_links) {
      delete row.removed_at;
      delete row.changed_at;
    }
    tick();

    toA("newer-wins", legacy);

    expect(links(a.db)[0]?.removed_at).not.toBeNull();
  });

  it.each(IMPORT_PATHS)("round-trips a removed link into a fresh database (%s path)", (path) => {
    const { a, owner, earlier, later } = pair(path);
    unlink(a.store, later, earlier);
    const fresh = fixture();

    importThrough(path, fresh.store, exportOf(a.store, owner.id));

    expect(links(fresh.db)).toEqual(links(a.db));
  });
});
