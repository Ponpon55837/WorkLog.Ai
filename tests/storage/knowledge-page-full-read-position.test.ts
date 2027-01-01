import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  KnowledgePageContextResult,
  KnowledgePageRecord,
  KnowledgePageSection,
  ProjectDataExport,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// #696: a `full` read of a written page delivers the newest window, a suffix of the Sessions after the page's position.
// The position after a save is `max(old, c_j)` with `j` the longest delivered prefix, so it moves to the newest Session
// shown only when the first Session after the old position was shown; the late list keeps `claimedRevision`'s prefix.

const SLUG = "architecture";
const ROUTES = "src/harbor/routes.ts";
const QUEUE = "src/harbor/queue.ts";
const PADDING = " The verified rule for this fictional topic stays small and cites its sources.".repeat(4);
// Every preview has the same size, so the window holds a fixed number of Sessions, measured by `windowCapacity`.
const ITEM = "A verified fact about the fictional harbor that is long enough to be cut at the preview limit.".repeat(2);
const WORK_SUMMARY = {
  outcomes: [ITEM, ITEM],
  scope: [ITEM, ITEM],
  decisions: [ITEM, ITEM],
  verification: [ITEM, ITEM],
  nextSteps: [ITEM, ITEM],
};
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

interface PositionRow {
  covered_through_completed_at: string | null;
  covered_through_session_id: string | null;
  checked_through_session_id: string | null;
  reviewed_through_revision: number;
  sourced_through: string | null;
  version: number;
}

interface Point {
  completedAt: string;
  id: string;
}

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function at(dayOfMonth: number, hour = 10, minute = 0): string {
  return new Date(Date.UTC(2030, 10, dayOfMonth, hour, minute)).toISOString();
}

function after(point: Point, position: Point): boolean {
  return (
    point.completedAt > position.completedAt || (point.completedAt === position.completedAt && point.id > position.id)
  );
}

function fakeId(index: number): string {
  return `00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

function exportOf(store: WorkIntelligenceStore, projectId: string): ProjectDataExport {
  return JSON.parse(JSON.stringify(store.exportProjectData({ projectIds: [projectId] }))) as ProjectDataExport;
}

function newStore(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

function fixture() {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 10, 28));
  const root = makeTemporaryDirectory("wi-full-read-position-");
  tempDirs.push(root);
  mkdirSync(join(root, "harbor"));
  const projectRoot = canonicalizeProjectRoot(join(root, "harbor"));
  const store = newStore();
  const project = store.addProject("Harbor", projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  const db = (store as unknown as { db: DatabaseSync }).db;
  return { store, project, projectRoot, db };
}

type Fixture = ReturnType<typeof fixture>;

function finalizeIn(
  store: WorkIntelligenceStore,
  projectRoot: string,
  key: string,
  completedAt: string,
  changedFiles: string[] = [],
  options: { inProgress?: boolean; brief?: boolean } = {},
): string {
  const result = store.finalizeSession({
    projectRoot,
    idempotencyKey: key,
    // Equal-length titles keep every preview the same size.
    title: `Session ${key.padEnd(16, "-").slice(0, 16)}`,
    summary: `${key} summary.`,
    workSummary: options.brief
      ? { outcomes: ["brief"], scope: [], decisions: [], verification: [], nextSteps: [] }
      : WORK_SUMMARY,
    changedFiles,
    completedAt,
    verification: { status: options.inProgress ? "in_progress" : "passed" },
  });
  if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session for ${key}.`);
  return result.session.id;
}

function written(f: Fixture) {
  const { store, projectRoot, project, db } = f;
  const finalize = (
    key: string,
    completedAt: string,
    changedFiles: string[] = [],
    options: { inProgress?: boolean; brief?: boolean } = {},
  ) => finalizeIn(store, projectRoot, key, completedAt, changedFiles, options);
  const routing = finalize("routing", at(10), [ROUTES]);
  const queueing = finalize("queueing", at(10, 11), [QUEUE]);
  const latest = finalize("latest", at(12), ["src/harbor/clock.ts"]);
  const sections: KnowledgePageSection[] = [
    { heading: "Routing", content: `Routes live in one file.${PADDING}`, sourceSessionIds: [routing] },
    { heading: "Queueing", content: `Jobs queue FIFO.${PADDING}`, sourceSessionIds: [queueing] },
  ];
  let saves = 0;
  const request = () => store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  const read = (extra: { reviewOnly?: boolean } = {}) =>
    store.getKnowledgePageContext({ projectRoot, slug: SLUG, ...extra });
  const save = (reviewToken: string) => {
    saves += 1;
    const saved = store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: `save-${saves}`,
      sections,
      reviewToken,
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(`Expected a save, got ${saved.outcome}.`);
  };
  const page = (): KnowledgePageRecord => {
    const listed = store.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages" || !listed.items[0]) throw new Error("Expected the page.");
    return listed.items[0];
  };
  const raw = () =>
    db
      .prepare(
        `SELECT covered_through_completed_at, covered_through_session_id, checked_through_session_id,
                reviewed_through_revision, sourced_through, version
         FROM knowledge_pages WHERE project_id = ? AND slug = ?`,
      )
      .get(project.id, SLUG) as unknown as PositionRow;
  const pointOf = (id: string): Point => {
    const row = db.prepare("SELECT id, completed_at FROM sessions WHERE id = ?").get(id) as {
      id: string;
      completed_at: string;
    };
    return { id: row.id, completedAt: row.completed_at };
  };
  const receiptOf = (id: string): number =>
    (db.prepare("SELECT receipt_revision FROM sessions WHERE id = ?").get(id) as { receipt_revision: number })
      .receipt_revision;
  /** The page's one position: the coverage, or the checked cursor when it is later. */
  const position = (): Point => {
    const row = raw();
    const coverage = { completedAt: row.covered_through_completed_at!, id: row.covered_through_session_id! };
    if (!row.checked_through_session_id) return coverage;
    const checked = pointOf(row.checked_through_session_id);
    return after(checked, coverage) ? checked : coverage;
  };
  request();
  save(full(read()).reviewToken);
  return {
    ...f,
    finalize,
    routing,
    queueing,
    latest,
    sections,
    request,
    read,
    save,
    page,
    raw,
    position,
    pointOf,
    receiptOf,
  };
}

function full(result: KnowledgePageContextResult) {
  if (result.outcome !== "knowledge_page_context" || !("mode" in result) || result.mode !== "full") {
    throw new Error(`Expected a full read, received ${JSON.stringify(result).slice(0, 160)}`);
  }
  return result;
}

function reviewRead(result: KnowledgePageContextResult) {
  if (result.outcome !== "knowledge_page_context" || !("mode" in result) || result.mode !== "review") {
    throw new Error(`Expected a review read, received ${JSON.stringify(result).slice(0, 160)}`);
  }
  return result;
}

/** How many equal-size previews one read holds, measured on a store of its own. */
function windowCapacity(): number {
  const f = fixture();
  for (let index = 0; index < 70; index += 1) finalizeIn(f.store, f.projectRoot, `probe-${index}`, at(3, 0, index));
  f.store.requestKnowledgePageUpdate({ projectRoot: f.projectRoot, slug: SLUG });
  const context = full(f.store.getKnowledgePageContext({ projectRoot: f.projectRoot, slug: SLUG }));
  expect(context.completeness.state).toBe("partial");
  return context.sessions.length;
}

const ENTRIES = {
  plain: (read: ReturnType<typeof written>["read"]) => full(read()),
  "reviewOnly (full_rewrite)": (read: ReturnType<typeof written>["read"]) => full(read({ reviewOnly: true })),
} as const;

describe("a full read of a written page moves the position only past what it delivered (#696)", () => {
  for (const [entry, readFull] of Object.entries(ENTRIES)) {
    it(`keeps every Session the window left out new after the save (70 new, ${entry})`, () => {
      const w = written(fixture());
      const before = w.position();
      const created: string[] = [];
      for (let index = 0; index < 70; index += 1) created.push(w.finalize(`n-${index}`, at(13, 0, index)));
      expect(w.page()).toMatchObject({ status: "has_new_data", newSessionCount: 70 });

      w.request();
      const context = readFull(w.read);
      expect(context.completeness.state).toBe("partial");
      const shown = new Set(context.sessions.map((session) => session.id));
      expect(shown.size).toBeLessThan(70);
      w.save(context.reviewToken);

      const unsent = created.filter((id) => !shown.has(id));
      expect(unsent.length).toBeGreaterThan(0);
      const position = w.position();
      expect(position).toEqual(before);
      for (const id of unsent) expect(after(w.pointOf(id), position), id).toBe(true);
      expect(w.page().status).not.toBe("fresh");
      expect(w.page().newSessionCount).toBeGreaterThanOrEqual(unsent.length);
    });
  }

  it("converges: review reads after the save deliver every left-out Session and the position never goes back", () => {
    const w = written(fixture());
    const created: string[] = [];
    for (let index = 0; index < 70; index += 1) created.push(w.finalize(`n-${index}`, at(13, 0, index)));
    w.request();
    const context = full(w.read());
    const perRound = context.sessions.length;
    const shownFirst = new Set(context.sessions.map((session) => session.id));
    w.save(context.reviewToken);

    const seen = new Set<string>();
    let previous = w.position();
    let rounds = 0;
    const limit = Math.ceil(70 / perRound) + 1;
    for (; rounds < limit && w.page().status !== "fresh"; rounds += 1) {
      const review = reviewRead(w.read());
      for (const session of review.sessions) seen.add(session.id);
      const last = review.sessions.filter((session) => session.reasons?.includes("new")).at(-1);
      const checked = w.store.markKnowledgePageChecked({
        projectRoot: w.projectRoot,
        slug: SLUG,
        reviewToken: review.reviewToken,
        ...(last ? { throughSessionId: last.id } : {}),
      });
      expect(checked.outcome).toBe("knowledge_page_checked");
      const position = w.position();
      expect(after(previous, position)).toBe(false);
      previous = position;
    }
    expect(w.page()).toMatchObject({ status: "fresh", newSessionCount: 0 });
    for (const id of created.filter((candidate) => !shownFirst.has(candidate))) expect(seen.has(id), id).toBe(true);
  });

  it("moves when the first Session after the position is exactly the oldest one shown, and not one past it", () => {
    const capacity = windowCapacity();
    const exact = written(fixture());
    for (let index = 0; index < capacity; index += 1) exact.finalize(`n-${index}`, at(13, 0, index));
    exact.request();
    const filled = full(exact.read());
    expect(filled.sessions).toHaveLength(capacity);
    exact.save(filled.reviewToken);
    expect(exact.page()).toMatchObject({ status: "fresh", newSessionCount: 0 });

    const over = written(fixture());
    const before = over.position();
    const first = over.finalize("n-first", at(13, 0, 0));
    for (let index = 1; index <= capacity; index += 1) over.finalize(`n-${index}`, at(13, 0, index));
    over.request();
    const context = full(over.read());
    expect(context.sessions.map((session) => session.id)).not.toContain(first);
    over.save(context.reviewToken);
    expect(over.position()).toEqual(before);
    expect(over.page().newSessionCount).toBeGreaterThanOrEqual(1);
  });

  it("compares the whole (completedAt, id) key when the Sessions after the position share one completion time", () => {
    const capacity = windowCapacity();
    const w = written(fixture());
    const before = w.position();
    const created: string[] = [];
    for (let index = 0; index <= capacity; index += 1) created.push(w.finalize(`same-${index}`, at(13)));
    const smallest = [...created].sort()[0]!;
    w.request();
    const context = full(w.read());
    expect(context.sessions.map((session) => session.id)).not.toContain(smallest);
    w.save(context.reviewToken);
    expect(w.position()).toEqual(before);
    expect(after(w.pointOf(smallest), w.position())).toBe(true);
  });

  it("compares the whole key when the position itself shares the completion time of the Sessions after it", () => {
    const capacity = windowCapacity();
    const { store: source, project, projectRoot } = fixture();
    const target = newStore();
    const finalize = (key: string, completedAt: string, files: string[] = []) =>
      finalizeIn(source, projectRoot, key, completedAt, files);
    const routing = finalize("routing", at(10), [ROUTES]);
    const positioned = finalize("positioned", at(13));
    const renamed = new Map([[positioned, fakeId(1)]]);
    const bring = () => {
      let text = JSON.stringify(exportOf(source, project.id));
      for (const [from, to] of renamed) text = text.replaceAll(from, to);
      target.importProjectData({ bundle: JSON.parse(text) as ProjectDataExport });
      target.updateProject(project.id, { status: "tracked" });
    };
    bring();
    const db = (target as unknown as { db: DatabaseSync }).db;
    const sections: KnowledgePageSection[] = [
      { heading: "Routing", content: `Routes live in one file.${PADDING}`, sourceSessionIds: [routing] },
    ];
    const saveFrom = (key: string) => {
      target.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
      const context = full(target.getKnowledgePageContext({ projectRoot, slug: SLUG }));
      const saved = target.saveKnowledgePage({
        projectRoot,
        slug: SLUG,
        idempotencyKey: key,
        sections,
        reviewToken: context.reviewToken,
      });
      expect(saved.outcome).toBe("knowledge_page_saved");
      return context;
    };
    const coverage = () =>
      db
        .prepare(
          "SELECT covered_through_completed_at AS completedAt, covered_through_session_id AS id FROM knowledge_pages WHERE slug = ?",
        )
        .get(SLUG) as unknown as Point;
    saveFrom("v1");
    expect(coverage()).toEqual({ completedAt: at(13), id: fakeId(1) });

    for (let index = 0; index <= capacity; index += 1) {
      renamed.set(finalize(`tied-${index}`, at(13)), fakeId(2 + index));
    }
    bring();
    const context = saveFrom("v2");
    expect(context.sessions.map((session) => session.id)).not.toContain(fakeId(2));
    expect(coverage()).toEqual({ completedAt: at(13), id: fakeId(1) });
    const listed = target.listKnowledgePages({ projectRoot });
    if (listed.outcome !== "knowledge_pages") throw new Error("Expected pages.");
    expect(listed.items[0]!.newSessionCount).toBeGreaterThanOrEqual(1);
  });

  it("keeps a late Session the window left out late, and clears one the window listed", () => {
    const capacity = windowCapacity();
    const w = written(fixture());
    const late = w.finalize("late", at(8), [ROUTES]);
    for (let index = 0; index < capacity; index += 1) w.finalize(`n-${index}`, at(13, 0, index));
    expect(w.page()).toMatchObject({ lateSessionCount: 1 });
    w.request();
    const context = full(w.read());
    expect(context.sessions.map((session) => session.id)).not.toContain(late);
    w.save(context.reviewToken);
    expect(w.page()).toMatchObject({ lateSessionCount: 1 });
    expect(w.raw().reviewed_through_revision).toBeLessThan(w.receiptOf(late));
    expect(reviewRead(w.read()).sessions.map((session) => session.id)).toContain(late);

    const control = written(fixture());
    const listedLate = control.finalize("late", at(8), [ROUTES]);
    control.request();
    const listed = full(control.read());
    expect(listed.sessions.map((session) => session.id)).toContain(listedLate);
    control.save(listed.reviewToken);
    expect(control.page()).toMatchObject({ status: "fresh", newSessionCount: 0 });
  });

  it("claims the receipt revision only through the leading late Sessions the window listed", () => {
    const capacity = windowCapacity();
    const w = written(fixture());
    const outside = w.finalize("late-outside", at(2), [ROUTES]);
    const inside = w.finalize("late-inside", at(11, 23), [ROUTES]);
    for (let index = 0; index < capacity - 2; index += 1) w.finalize(`n-${index}`, at(13, 0, index));
    expect(w.page()).toMatchObject({ lateSessionCount: 2 });
    w.request();
    const context = full(w.read());
    const shown = context.sessions.map((session) => session.id);
    expect(shown).toContain(inside);
    expect(shown).not.toContain(outside);
    w.save(context.reviewToken);
    expect(w.raw().reviewed_through_revision).toBeLessThan(w.receiptOf(outside));
    expect(w.page()).toMatchObject({ lateSessionCount: 2 });
  });

  for (const kind of ["voided", "in progress"] as const) {
    it(`reads the first Session after the position with the window's own conditions (${kind})`, () => {
      const capacity = windowCapacity();
      const w = written(fixture());
      const skipped =
        kind === "voided" ? w.finalize("skipped", at(13), []) : w.finalize("skipped", at(13), [], { inProgress: true });
      if (kind === "voided") w.store.setSessionVoid({ sessionId: skipped, voided: true, reason: "synthetic void" });
      // The valid Sessions after it fill the window exactly, so the window stops right after the skipped one.
      for (let index = 0; index < capacity; index += 1) w.finalize(`n-${index}`, at(14, 0, index));
      w.request();
      const context = full(w.read());
      expect(context.sessions.map((session) => session.id)).not.toContain(skipped);
      w.save(context.reviewToken);
      expect(w.page()).toMatchObject({ status: "fresh", newSessionCount: 0 });
    });
  }

  it("ends the window at the first Session that does not fit, so a later small one cannot carry the position past it", () => {
    const capacity = windowCapacity();
    const w = written(fixture());
    const before = w.position();
    const small = w.finalize("small", at(13, 0, 0), [], { brief: true });
    const large = w.finalize("large", at(13, 0, 1));
    for (let index = 0; index < capacity; index += 1) w.finalize(`n-${index}`, at(13, 1, index));
    w.request();
    const context = full(w.read());
    const shown = context.sessions.map((session) => session.id);
    expect(shown).not.toContain(large);
    expect(shown).not.toContain(small);
    w.save(context.reviewToken);
    expect(w.position()).toEqual(before);
    expect(after(w.pointOf(large), w.position())).toBe(true);
  });

  it("stops before e2 on every order when e2 is not delivered", () => {
    const capacity = windowCapacity();
    // Completion order: e1 < e2 < e3, where e3 stands for the newest Sessions that fill the window.
    const w = written(fixture());
    const before = w.position();
    const e1 = w.finalize("e1", at(13, 0, 0));
    const e2 = w.finalize("e2", at(13, 0, 1));
    for (let index = 0; index < capacity; index += 1) w.finalize(`e3-${index}`, at(13, 1, index));
    w.request();
    const context = full(w.read());
    const shown = context.sessions.map((session) => session.id);
    expect(shown).not.toContain(e2);
    w.save(context.reviewToken);
    expect(after(w.pointOf(e2), w.position())).toBe(true);
    expect(after(w.pointOf(e1), w.position())).toBe(true);
    expect(w.position()).toEqual(before);

    // Receipt order: ℓe1 and ℓe3 are listed, ℓe2 between them is not.
    const r = written(fixture());
    const l1 = r.finalize("late-e1", at(11, 22), [ROUTES]);
    const l2 = r.finalize("late-e2", at(2), [ROUTES]);
    const l3 = r.finalize("late-e3", at(11, 23), [ROUTES]);
    for (let index = 0; index < capacity - 3; index += 1) r.finalize(`n-${index}`, at(13, 0, index));
    r.request();
    const lateRead = full(r.read());
    const lateShown = lateRead.sessions.map((session) => session.id);
    expect(lateShown).toEqual(expect.arrayContaining([l1, l3]));
    expect(lateShown).not.toContain(l2);
    r.save(lateRead.reviewToken);
    expect(r.raw().reviewed_through_revision).toBeGreaterThanOrEqual(r.receiptOf(l1));
    expect(r.raw().reviewed_through_revision).toBeLessThan(r.receiptOf(l2));
    expect(r.page()).toMatchObject({ lateSessionCount: 2 });
  });

  it("keeps the first full save of an empty page starting from the oldest Session shown", () => {
    const f = fixture();
    const created: string[] = [];
    for (let index = 0; index < 70; index += 1)
      created.push(finalizeIn(f.store, f.projectRoot, `n-${index}`, at(13, 0, index)));
    f.store.requestKnowledgePageUpdate({ projectRoot: f.projectRoot, slug: SLUG });
    const context = full(f.store.getKnowledgePageContext({ projectRoot: f.projectRoot, slug: SLUG }));
    expect(context.completeness.state).toBe("partial");
    const saved = f.store.saveKnowledgePage({
      projectRoot: f.projectRoot,
      slug: SLUG,
      idempotencyKey: "first",
      sections: [{ heading: "Routing", content: "資料不足", sourceSessionIds: [] }],
      reviewToken: context.reviewToken,
    });
    expect(saved).toMatchObject({ outcome: "knowledge_page_saved", page: { status: "fresh", newSessionCount: 0 } });
    expect(created.at(-1)).toBe(context.sessions[0]?.id);
  });

  it("gives every written page a position, from an Agent save, a Web edit and an import", () => {
    const w = written(fixture());
    const pageId = (w.db.prepare("SELECT id FROM knowledge_pages WHERE slug = ?").get(SLUG) as { id: string }).id;
    const edited = w.store.updateKnowledgePage({ pageId, sections: w.sections });
    expect(edited.outcome).toBe("knowledge_page_updated");
    const imported = newStore();
    imported.importProjectData({ bundle: exportOf(w.store, w.project.id) });
    for (const store of [w.store, imported]) {
      const db = (store as unknown as { db: DatabaseSync }).db;
      const missing = db
        .prepare(
          `SELECT COUNT(*) AS count FROM knowledge_pages
           WHERE version > 0 AND sourced_through IS NULL AND covered_through_completed_at IS NULL`,
        )
        .get() as { count: number };
      const written = db.prepare("SELECT COUNT(*) AS count FROM knowledge_pages WHERE version > 0").get() as {
        count: number;
      };
      expect(written.count).toBeGreaterThan(0);
      expect(missing.count).toBe(0);
    }
  });
});
