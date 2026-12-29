import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGE_WAITS_HINT } from "../../packages/storage/src/knowledge-page-reminder.js";
import { KNOWLEDGE_PAGE_STATE } from "../../packages/storage/src/projector/knowledge-page-state.js";
import { resetProjection } from "../../packages/storage/src/projector/projector.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { runImmediateTransaction } from "../../packages/storage/src/sqlite-transaction.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { pageReadToken } from "../helpers/knowledge-page-fixture.js";
import { observeReads } from "../helpers/observe-reads.js";

const cleanups: Array<() => void> = [];
afterEach(() => {
  vi.useRealTimers();
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

const PATH = "src/lease.ts";
const SLUG = "pitfalls";

/** A tracked project with one page, saved from one Session and reviewed through it. */
function world() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-page-reminder-")));
  cleanups.push(() => rmSync(root, { recursive: true, force: true }));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 10));
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  const db = store.databaseHandle;
  const project = store.addProject("Fictional Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (key: string, completedAt?: string) => {
    vi.setSystemTime(Date.now() + 60_000);
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `Synthetic ${key}.`,
      changedFiles: [PATH],
      verification: { status: "passed" },
      ...(completedAt ? { completedAt } : {}),
    });
    if (result.outcome !== "finalized") throw new Error(`Expected finalize, got ${result.outcome}.`);
    return result;
  };
  const source = finalize("source").session.id;
  store.requestKnowledgePageUpdate({ projectRoot: root, slug: SLUG });
  const saved = store.saveKnowledgePage({
    projectRoot: root,
    slug: SLUG,
    idempotencyKey: "page",
    sections: [{ heading: "Lease", content: "Synthetic.", sourceSessionIds: [source] }],
    reviewToken: pageReadToken(store, root, SLUG),
  });
  if (saved.outcome !== "knowledge_page_saved") throw new Error(`Expected a save, got ${saved.outcome}.`);
  buildProjections(store);
  const listed = () => {
    const context = store.getContext(root);
    if (context.outcome !== "context") throw new Error("Expected a context.");
    return context.pendingRequests.knowledgePages.map(({ slug }) => slug);
  };
  return { root, store, db, project, source, finalize, listed };
}

type World = ReturnType<typeof world>;

/** What makes the page wait, up to the last Session of it, whose finalize is the one asked for its reminder. */
const SITUATIONS: Array<{ name: string; waits: boolean; prepare: (world: World) => void; last?: string }> = [
  { name: "nothing but one new Session", waits: false, prepare: () => {} },
  { name: "two new Sessions", waits: false, prepare: ({ finalize }) => void finalize("one") },
  {
    name: "an update request",
    waits: true,
    prepare: ({ store, root }) => void store.requestKnowledgePageUpdate({ projectRoot: root, slug: SLUG }),
  },
  {
    name: "a voided source",
    waits: true,
    prepare: ({ store, source }) => void store.setSessionVoid({ sessionId: source, voided: true, reason: "x" }),
  },
  {
    name: "a corrected source",
    waits: true,
    prepare: ({ store, source }) => void store.updateSessionTitle({ sessionId: source, title: "Corrected" }),
  },
  {
    name: "three new Sessions of which two are voided once the list named the page",
    waits: false,
    prepare: ({ store, finalize, listed }) => {
      const [, ...taken] = ["new-1", "new-2", "new-3"].map((key) => finalize(key).session.id);
      expect(listed()).toEqual([SLUG]);
      for (const sessionId of taken) store.setSessionVoid({ sessionId, voided: true, reason: "x" });
    },
  },
  {
    name: "three late Sessions",
    waits: true,
    prepare: ({ finalize }) => {
      finalize("late-1", "2030-01-01T00:00:00.000Z");
      finalize("late-2", "2030-01-02T00:00:00.000Z");
    },
    last: "2030-01-03T00:00:00.000Z",
  },
  {
    name: "three new Sessions",
    waits: true,
    prepare: ({ finalize }) => {
      finalize("new-1");
      finalize("new-2");
    },
  },
];

describe("the reminder of a finalize and the startup context's list of pages", () => {
  it.each(SITUATIONS)("say the same after $name", ({ waits, prepare, last }) => {
    const opened = world();
    prepare(opened);
    const { knowledgePageMaintenanceHint: hint } = opened.finalize("asked", last);
    expect(hint).toBe(waits ? PAGE_WAITS_HINT : undefined);
    expect(opened.listed()).toEqual(waits ? [SLUG] : []);
  });

  it.each(SITUATIONS)("say the same while the page state is being built, after $name", ({ name, prepare, last }) => {
    const opened = world();
    prepare(opened);
    runImmediateTransaction(opened.db, () => resetProjection(opened.db, KNOWLEDGE_PAGE_STATE));
    // The requests are facts; the other reasons are not known until the build is through.
    const waits = name === "an update request";
    const { knowledgePageMaintenanceHint: hint } = opened.finalize("asked", last);
    expect(hint).toBe(waits ? PAGE_WAITS_HINT : undefined);
    expect(opened.listed()).toEqual(waits ? [SLUG] : []);
  });

  it.each([
    { name: "current, and no page waits", waits: false, behind: false, prepare: () => {} },
    {
      name: "current, and a page waits",
      waits: true,
      behind: false,
      prepare: ({ root, store, listed }: World) => {
        store.requestKnowledgePageUpdate({ projectRoot: root, slug: SLUG });
        listed();
      },
    },
    {
      name: "behind by the page of another project, and no page waits",
      waits: false,
      behind: true,
      prepare: ({ store }: World) => {
        const other = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-other-page-")));
        cleanups.push(() => rmSync(other, { recursive: true, force: true }));
        store.updateProject(store.addProject("Fictional Meadow", other).id, { status: "tracked" });
        store.requestKnowledgePageUpdate({ projectRoot: other, slug: SLUG });
      },
    },
    {
      name: "behind, and a page waits",
      waits: true,
      behind: true,
      prepare: ({ store, source }: World) =>
        void store.setSessionVoid({ sessionId: source, voided: true, reason: "x" }),
    },
  ])("take the write lock again only where the page state is behind: $name", ({ waits, behind, prepare }) => {
    const opened = world();
    prepare(opened);
    const { value, totals } = withReadProbe(opened.db, () => opened.finalize("asked"));
    expect(value.knowledgePageMaintenanceHint).toBe(waits ? PAGE_WAITS_HINT : undefined);
    expect(totals.writeLock!.transactions > 1).toBe(behind);
  });

  it("takes the write lock once in a project without a page, however far behind the page state is", () => {
    const { store, db, source } = world();
    store.setSessionVoid({ sessionId: source, voided: true, reason: "x" });
    const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-no-page-")));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const bare = store.addProject("Fictional Meadow", root);
    store.updateProject(bare.id, { status: "tracked" });
    const { value, totals } = withReadProbe(db, () =>
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: "bare",
        title: "Session bare",
        summary: "Synthetic bare.",
        changedFiles: [PATH],
        verification: { status: "passed" },
      }),
    );
    expect(value).toMatchObject({ outcome: "finalized", session: { projectId: bare.id } });
    expect(value).not.toHaveProperty("knowledgePageMaintenanceHint");
    expect(totals.writeLock?.transactions).toBe(1);
  });

  it("costs a new Session the same whatever number of pages the project has", () => {
    const costOf = (pages: number) => {
      const { store, db, finalize } = world();
      runImmediateTransaction(db, () => {
        const columns = (db.prepare("PRAGMA table_info(knowledge_pages)").all() as Array<{ name: string }>)
          .map(({ name }) => name)
          .filter((name) => !["id", "slug", "walk_seq", "vv"].includes(name))
          .join(", ");
        const copy = db.prepare(
          `INSERT INTO knowledge_pages (id, slug, ${columns}) SELECT ?1, ?1, ${columns} FROM knowledge_pages WHERE slug = ?2`,
        );
        for (let n = 1; n < pages; n += 1) copy.run(`copy-${n}`, SLUG);
      });
      buildProjections(store);
      const { totals: whole } = withReadProbe(db, () => finalize("whole"));
      const { result, reads } = observeReads(db, () => finalize("asked"));
      expect(result.knowledgePageMaintenanceHint).toBeUndefined();
      const ofPages = reads.filter(({ sql }) => /knowledge_page/.test(sql));
      expect(ofPages.length).toBeGreaterThan(0);
      return {
        statements: ofPages.length,
        rows: ofPages.reduce((sum, read) => sum + read.rows, 0),
        vmSteps: ofPages.reduce((sum, read) => sum + (read.vmSteps ?? 0), 0),
        // The triggers of the Session's INSERT ask the pages too, which no statement above shows.
        finalizeVmSteps: whole.vmSteps,
      };
    };
    const [few, many] = [costOf(10), costOf(1_000)];
    console.log(JSON.stringify({ few, many }));
    expect(many).toEqual(few);
  });

  it("costs the same however many Sessions the project has, up to the position of its page and after it", () => {
    const costOf = (upTo: number, after: number) => {
      const { store, db, source, finalize } = world();
      const own = ["id", "idempotency_key", "completed_at", "walk_seq", "change_seq", "content_seq", "vv"];
      const columns = (db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>)
        .map(({ name }) => name)
        .filter((name) => !own.includes(name))
        .join(", ");
      const copy = db.prepare(
        `INSERT INTO sessions (id, idempotency_key, completed_at, ${columns})
         SELECT ?1, ?1, ?2, ${columns} FROM sessions WHERE id = ?3`,
      );
      runImmediateTransaction(db, () => {
        for (const [count, day] of [
          [upTo, 1],
          [after, 20],
        ] as const) {
          for (let n = 0; n < count; n += 1) {
            copy.run(`${day}-${n}`, new Date(Date.UTC(2030, 0, day) + n * 1000).toISOString(), source);
          }
        }
      });
      buildProjections(store);
      const { result, reads } = observeReads(db, () => finalize("asked"));
      const asked = reads.filter(({ sql }) => /knowledge_page_|idx_sessions_readable/.test(sql));
      expect(asked.length).toBeGreaterThan(0);
      return {
        hint: result.knowledgePageMaintenanceHint,
        statements: asked.length,
        rows: asked.reduce((sum, read) => sum + read.rows, 0),
        vmSteps: asked.reduce((sum, read) => sum + (read.vmSteps ?? 0), 0),
      };
    };
    const [few, many] = [costOf(10, 0), costOf(2_000, 0)];
    expect(few.hint).toBeUndefined();
    expect(many).toEqual(few);
    const [waits, more] = [costOf(10, 3), costOf(10, 2_000)];
    expect(waits.hint).toBe(PAGE_WAITS_HINT);
    expect(more).toEqual(waits);
  });
});

describe("the list of pages", () => {
  it("reads the files of no cited Session", () => {
    const { store, db, project, source } = world();
    store.setSessionVoid({ sessionId: source, voided: true, reason: "x" });
    buildProjections(store);
    const { result, reads } = observeReads(db, () => store.listKnowledgePages({ projectId: project.id }));
    expect(result).toMatchObject({
      items: [{ slug: SLUG, reviewSections: [{ sources: [{ sourceSessionId: source }] }] }],
    });
    expect(reads.filter(({ sql }) => /content_seq AS changed_revision/.test(sql)).map(({ rows }) => rows)).toEqual([1]);
    expect(reads.filter(({ sql }) => sql.includes("changed_files"))).toEqual([]);
  });
});
