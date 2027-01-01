// #659: the waiting list has a row per kind, reason and project, so one project with many reminders hides nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isAttentionItemGroup, type AttentionItem, type AttentionQuery } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { attentionPage, nextAttentionCursor, shownReminders } from "../helpers/attention-pages.js";
import { buildProjections } from "../helpers/build-projections.js";
import { fixture, type Fixture } from "../helpers/repro-fixture.js";
import { withholdStaleness } from "../helpers/staleness-pending.js";

type Project = ReturnType<Fixture["project"]>;
interface Work {
  decisions?: number;
  nextSteps?: string[];
  contradicted?: string[];
  missing?: boolean;
  files?: string[];
}

let day = 0;

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2029, 0, 1) }));
afterEach(() => void vi.useRealTimers());

function finalize(store: WorkIntelligenceStore, { root }: Project, work: Work = {}): string {
  // Work on files comes after every rule, which is of 2029, as the clock.
  const at = new Date(Date.UTC(work.files ? 2030 : 2026, 0, 1) + (day += 1) * 60_000).toISOString();
  const saved = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: `fictional-${day}`,
    title: "Fictional work",
    summary: "Fictional work.",
    completedAt: at,
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: Array.from({ length: work.decisions ?? 0 }, (_, index) => ({
        text: `Decision ${day}-${index}`,
        origin: "agent_autonomous" as const,
      })),
      verification: [],
      nextSteps: work.nextSteps ?? [],
    },
    contradictedKnowledgeIds: work.contradicted ?? [],
    ...(work.missing ? {} : { changedFiles: work.files ?? [], verification: { status: "passed" as const } }),
  });
  if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  return saved.session.id;
}

/** Decisions of `project`, 20 to a Session. */
function decide(store: WorkIntelligenceStore, project: Project, count: number): void {
  for (let left = count; left > 0; left -= 20) finalize(store, project, { decisions: Math.min(left, 20) });
}

function record(store: WorkIntelligenceStore, { root }: Project, key: string, appliesTo?: string[]): string {
  const saved = store.recordKnowledge(
    {
      projectRoot: root,
      idempotencyKey: key,
      kind: "gotcha",
      title: `Rule ${key}`,
      body: `Fictional rule ${key}.`,
      appliesTo,
    },
    "agent",
  );
  if (saved.outcome !== "knowledge_recorded") throw new Error(saved.outcome);
  return saved.knowledge.id;
}

function choose(store: WorkIntelligenceStore, item: AttentionItem, action: "hide" | "restore" = "hide"): void {
  store.updateAttentionPreference({
    projectId: item.projectId!,
    kind: item.kind,
    sourceId: item.sourceId,
    sourceRevision: item.sourceRevision,
    expectedRevision: item.preference!.revision,
    action,
  });
}

/** What each row stands for: its kind and how many. */
const rowsOf = (store: WorkIntelligenceStore, query: AttentionQuery) =>
  attentionPage(store, { limit: 50, ...query }).items.map((entry) => [
    entry.kind,
    isAttentionItemGroup(entry) ? entry.count : "single",
  ]);

const onlyGroup = (store: WorkIntelligenceStore, query: AttentionQuery) => {
  const [entry, ...others] = attentionPage(store, query).items;
  if (!entry || others.length > 0 || !isAttentionItemGroup(entry)) throw new Error("Expected one group.");
  return entry;
};

describe("the rows of the waiting list (#659)", () => {
  it("shows every kind on the first page beside 200 decisions of one project, each with its count", () => {
    const { store, project } = fixture();
    const [quiet, busy] = [project("quiet"), project("busy")];
    const rules = ["a", "b", "c"].map((key) => record(store, quiet, key));
    finalize(store, quiet, { nextSteps: ["One", "Two"], contradicted: rules });
    finalize(store, quiet, { missing: true });
    for (const slug of ["architecture", "pitfalls"])
      store.requestKnowledgePageUpdate({ projectRoot: quiet.root, slug });
    store.createMetadataBackfillRequest({ projectId: quiet.id });
    store.createReportSynthesisRequest({
      period: "day",
      date: "2026-01-01",
      projectId: quiet.id,
      idempotencyKey: "report",
    });
    decide(store, busy, 200);
    buildProjections(store);

    const page = attentionPage(store, { limit: 50 });

    expect(rowsOf(store, {}).sort()).toEqual([
      ["backfill", "single"],
      ["decision", 200],
      ["knowledge", 3],
      ["knowledge_page", 2],
      ["metadata", "single"],
      ["outstanding", "single"],
      ["synthesis", "single"],
    ]);
    expect(page).toMatchObject({ total: 209, suppressedCount: 0, completeness: { state: "complete" } });
    const group = page.items.find(({ kind }) => kind === "decision")!;
    const newest = attentionPage(store, { projectId: busy.id, kind: "decision", limit: 3 }).items;
    expect(group).toEqual({
      id: `decision:pending:${busy.id}`,
      kind: "decision",
      reason: "pending",
      projectId: busy.id,
      count: 200,
      updatedAt: newest[0]!.updatedAt,
      preview: newest,
    });
  });

  it("puts reasons of one kind in groups of their own", () => {
    const { store, project } = fixture();
    const own = project("own");
    const forks = ["a", "b"].map((key) => record(store, own, key));
    for (const [index, supersedes] of [...forks, ...forks].entries())
      store.recordKnowledge(
        {
          projectRoot: own.root,
          idempotencyKey: `new-${index}`,
          kind: "gotcha",
          title: "New rule",
          body: `Fictional replacement ${index}.`,
          supersedesId: supersedes,
        },
        "agent",
      );
    finalize(store, own, { contradicted: ["c", "d", "e"].map((key) => record(store, own, key)) });
    buildProjections(store);

    const groups = attentionPage(store, { kind: "knowledge" }).items;

    expect(groups).toMatchObject([
      { id: `knowledge:forked:${own.id}`, count: 2 },
      { id: `knowledge:review:${own.id}`, count: 3 },
    ]);
  });

  it("folds a list of one project or of one kind, and neither one of both nor what is put away", () => {
    const { store, project } = fixture();
    const [a, b] = [project("a"), project("b")];
    decide(store, a, 25);
    finalize(store, a, { nextSteps: ["One"] });
    decide(store, b, 1);
    expect(rowsOf(store, { projectId: a.id })).toEqual([
      ["decision", 25],
      ["outstanding", "single"],
    ]);
    // The decision of b is alone: a plain reminder.
    expect(rowsOf(store, { kind: "decision" })).toEqual([
      ["decision", "single"],
      ["decision", 25],
    ]);
    expect(rowsOf(store, { projectId: a.id, kind: "decision" })).toEqual(Array(25).fill(["decision", "single"]));
    const listed = attentionPage(store, { projectId: a.id, kind: "decision", limit: 50 });
    for (const item of shownReminders(listed.items).slice(0, 2)) choose(store, item);
    expect(rowsOf(store, { view: "suppressed" })).toEqual([
      ["decision", "single"],
      ["decision", "single"],
    ]);
  });

  it("places and counts a group by what is not put away, down to one reminder and none", () => {
    const { store, project } = fixture();
    const [own, other] = [project("own"), project("other")];
    for (let i = 0; i < 3; i += 1) finalize(store, own, { decisions: 1 });
    decide(store, other, 1);
    finalize(store, own, { decisions: 1 });
    const query = { projectId: own.id, kind: "decision" } as const;
    const all = shownReminders(attentionPage(store, query).items);
    expect(rowsOf(store, {})).toEqual([
      ["decision", 4],
      ["decision", "single"],
    ]);

    choose(store, all[0]!);

    // Its newest member is now older than the decision of the other project.
    const [first, group] = attentionPage(store, {}).items;
    expect(first).toMatchObject({ projectId: other.id });
    expect(group).toMatchObject({ count: 3, updatedAt: all[1]!.updatedAt });
    expect(shownReminders([group!]).map(({ id }) => id)).toEqual(all.slice(1).map(({ id }) => id));

    for (const item of all.slice(1, 3)) choose(store, item);
    expect(attentionPage(store, {}).items).toMatchObject([{ projectId: other.id }, { id: all[3]!.id }]);

    choose(store, all[3]!);
    expect(attentionPage(store, {})).toMatchObject({ items: [{ projectId: other.id }], total: 1, suppressedCount: 4 });
    expect(attentionPage(store, { projectId: own.id })).toMatchObject({ items: [], total: 0, suppressedCount: 4 });
  });

  it("counts a member put away again once something happened to it", () => {
    const { store, project } = fixture();
    const own = project("own");
    const rules = ["a", "b", "c"].map((key) => record(store, own, key));
    finalize(store, own, { contradicted: rules });
    buildProjections(store);
    const query = { kind: "knowledge" } as const;
    const [first] = onlyGroup(store, query).preview;
    choose(store, first!);
    expect(onlyGroup(store, query).count).toBe(2);

    finalize(store, own, { contradicted: [first!.sourceId] });
    buildProjections(store);

    const group = onlyGroup(store, query);
    expect(group.count).toBe(3);
    expect(group.preview[0]!.sourceId).toBe(first!.sourceId);
  });

  it("reads what is put away and every count once for a walk, whose pages are those of a store that holds nothing", () => {
    const { store, project, db } = fixture({ onDisk: true });
    const [busy, last] = [project("busy"), project("last")];
    finalize(store, last, { decisions: 2 });
    decide(store, busy, 100);
    buildProjections(store);
    const listed = attentionPage(store, { projectId: busy.id, kind: "decision", limit: 50 }).items;
    for (const item of shownReminders(listed)) choose(store, item);
    const { file } = db.prepare("PRAGMA database_list").get() as { file: string };
    const query = { limit: 1, cursor: nextAttentionCursor(attentionPage(store, { limit: 1 }))! };
    const other = new WorkIntelligenceStore(file);
    try {
      const read = (from: WorkIntelligenceStore) =>
        withReadProbe(from.databaseHandle, () => attentionPage(from, query));
      const [held, fresh] = [read(store), read(other)];

      expect(held.value).toEqual(fresh.value);
      expect(held.value.items).toMatchObject([{ projectId: last.id, count: 2 }]);
      // The 50 put away are read as choices, as rows and by what they are about.
      expect(fresh.totals.rows).toBeGreaterThan(150);
      expect(held.totals.rows).toBeLessThan(fresh.totals.rows / 2);
    } finally {
      other.close();
    }
  });

  it("reads them again for each page while a kind is still being prepared, which changes without a write", () => {
    const { store, project, db } = fixture();
    const [own, other] = [project("own"), project("other")];
    const rules = ["a", "b"].map((key) => record(store, own, key, ["src/own.ts"]));
    finalize(store, own, { contradicted: rules, files: ["src/own.ts"] });
    buildProjections(store);
    for (const item of onlyGroup(store, { projectId: own.id }).preview) choose(store, item);
    finalize(store, own, { files: ["src/own.ts"] });
    finalize(store, other, { contradicted: [record(store, other, "c")], files: ["src/other.ts"], decisions: 1 });
    buildProjections(store);

    // Until it can be told what changed, the rules stay put away.
    const restore = withholdStaleness(db);
    const first = attentionPage(store, { limit: 1 });
    expect(first).toMatchObject({ items: [{ projectId: other.id }], suppressedCount: rules.length });
    restore();

    const second = attentionPage(store, { limit: 1, cursor: nextAttentionCursor(first)! });
    expect(second.items).toMatchObject([{ projectId: own.id, count: rules.length }]);
  });

  describe("something written between two pages", () => {
    /** Two projects with three decisions each, and the cursor after the row of the one written last. */
    function halfway() {
      const f = fixture();
      const [older, newer] = [f.project("older"), f.project("newer")];
      for (const project of [older, newer]) for (let i = 0; i < 3; i += 1) finalize(f.store, project, { decisions: 1 });
      const first = attentionPage(f.store, { limit: 1 });
      expect(first.items).toMatchObject([{ projectId: newer.id, count: 3 }]);
      return { store: f.store, older, newer, cursor: nextAttentionCursor(first)! };
    }
    const CHANGED = { outcome: "invalid_cursor", reason: "data_changed" };

    it("refuses the cursor after a new decision, and lists its group on top from the start", () => {
      const { store, older, newer, cursor } = halfway();
      finalize(store, older, { decisions: 1 });

      expect(store.getAttention({ limit: 1, cursor })).toEqual(CHANGED);
      expect(attentionPage(store, {}).items).toMatchObject([
        { projectId: older.id, count: 4 },
        { projectId: newer.id, count: 3 },
      ]);
    });

    it("refuses it after the newest of a group was reviewed, and lists that group once, one less", () => {
      const { store, older, newer, cursor } = halfway();
      const newest = onlyGroup(store, { projectId: newer.id }).preview[0]!;
      store.reviewSessionDecision({ projectRoot: newer.root, decisionId: newest.sourceId, reviewStatus: "confirmed" });

      expect(store.getAttention({ limit: 1, cursor })).toEqual(CHANGED);
      expect(attentionPage(store, {}).items).toMatchObject([
        { projectId: newer.id, count: 2 },
        { projectId: older.id, count: 3 },
      ]);
    });

    it("refuses it after the newest of a group was put away", () => {
      const { store, newer, cursor } = halfway();
      choose(store, onlyGroup(store, { projectId: newer.id }).preview[0]!);
      expect(store.getAttention({ limit: 1, cursor })).toEqual(CHANGED);
    });

    it("goes on after reads, which write nothing it is about", () => {
      const { store, older, cursor } = halfway();
      store.getContext(older.root);
      store.getAttention({});
      expect(attentionPage(store, { limit: 1, cursor }).items).toMatchObject([{ projectId: older.id, count: 3 }]);
    });
  });
});
