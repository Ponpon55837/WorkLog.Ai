import { rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { KNOWLEDGE_PAGE_DEFAULTS, type ContextResult } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { builtBeforeReads } from "../helpers/build-projections.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const PROJECTS = 24;
const DEFAULTS: readonly string[] = KNOWLEDGE_PAGE_DEFAULTS.map(({ slug }) => slug);
const stores: WorkIntelligenceStore[] = [];
const dirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of dirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Mulberry32: the same projects every run. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4_294_967_296;
  };
}

/** `built`: the indexes are brought up to date before each read, as the sweep of a server does. */
function setup(built = true, file = ":memory:") {
  const opened = new WorkIntelligenceStore(file);
  const store = built ? builtBeforeReads(opened) : opened;
  stores.push(store);
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2031, 0, 1));
  return store;
}

interface Written {
  slug: string;
  stale: boolean;
}

/** A project with these pages: the written ones in the order a context takes them, and the blank ones beside them. */
function project(
  store: WorkIntelligenceStore,
  name: string,
  pages: ReadonlyArray<{ slug: string; length: number; written: boolean; stale: boolean }>,
) {
  const root = makeTemporaryDirectory("work-intelligence-left-out-");
  dirs.push(root);
  store.updateProject(store.addProject(name, root).id, { status: "tracked" });
  const source = (key: string) => {
    vi.setSystemTime(Date.now() + 1_000);
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `${name}-${key}`,
      title: `Source ${key}`,
      summary: "A fictional source.",
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    vi.advanceTimersByTime(1);
    return result.session.id;
  };
  const kept = source("kept");
  const corrected = source("corrected");
  for (const { slug, length, written, stale } of pages) {
    vi.setSystemTime(Date.now() + 1_000);
    const asked = { projectRoot: root, slug, title: `Title ${slug}`, question: `What of ${slug}?` };
    expect(store.requestKnowledgePageUpdate(asked).outcome).toBe("knowledge_page_update_requested");
    if (!written) continue;
    const read = store.getKnowledgePageContext({ projectRoot: root, slug });
    if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
    const saved = store.saveKnowledgePage({
      reviewToken: read.reviewToken,
      projectRoot: root,
      slug,
      idempotencyKey: `${name}-${slug}`,
      sections: [
        { heading: "Notes", content: `${"字".repeat(length - 1)}。`, sourceSessionIds: [stale ? corrected : kept] },
      ],
    });
    expect(saved.outcome).toBe("knowledge_page_saved");
  }
  vi.setSystemTime(Date.now() + 1_000);
  store.updateSessionSummary({ sessionId: corrected, idempotencyKey: `${name}-fix`, summary: "Corrected." });
  const inTurn = [
    ...DEFAULTS.flatMap((slug) => pages.filter((page) => page.slug === slug)),
    ...pages.filter((page) => !DEFAULTS.includes(page.slug)),
  ];
  return { root, written: inTurn.filter((page) => page.written) as Written[] };
}

/** Leaves the state of the pages as it is while it is being built again. */
function holdRebuilding(store: WorkIntelligenceStore): void {
  (store as unknown as { db: { exec(sql: string): void } }).db.exec(
    `DELETE FROM projection_state WHERE name = 'knowledge_page_state';
     CREATE TRIGGER hold_pages BEFORE INSERT ON projection_state WHEN NEW.name = 'knowledge_page_state'
     BEGIN SELECT RAISE(IGNORE); END`,
  );
}

function contextOf(store: WorkIntelligenceStore, root: string, task?: string): ContextResult {
  const context = store.getContext(root, task === undefined ? {} : { task });
  if (context.outcome !== "context") throw new Error(context.outcome);
  return context;
}

/** shown ⊎ counted in `omitted` = the written pages, and what is named there is true of the page. */
function expectEveryPageOnce(context: ContextResult, written: readonly Written[]): void {
  const shown = context.knowledgePages.map((page) => page.slug);
  expect(shown).toEqual(written.slice(0, shown.length).map((page) => page.slug));
  const rows = (context.omitted ?? []).filter((omission) => omission.section === "knowledgePages");
  const left = written.slice(shown.length);
  expect(rows.map((row) => row.count)).toEqual(left.length > 0 ? [left.length] : []);
  const row = rows[0];
  const entries = row?.entries ?? [];
  const ids = row?.ids ?? [];
  const stale = left.filter((page) => page.stale).map((page) => page.slug);
  const fresh = left.filter((page) => !page.stale).map((page) => page.slug);
  expect(entries.map((entry) => entry.id).sort()).toEqual([...stale].sort());
  expect(entries.every((entry) => entry.needsReview === true)).toBe(true);
  expect(ids).toHaveLength(Math.min(3, fresh.length));
  expect(new Set(ids).size).toBe(ids.length);
  expect(ids.every((id) => fresh.includes(id))).toBe(true);
  expect(row?.moreIds ?? 0).toBe(fresh.length - ids.length);
}

/** A page that takes a third of the text of a context: its heading and content are 1,500 characters. */
const FULL = 1_490;
const filled = (slug: string, stale = false) => ({ slug, length: FULL, written: true, stale });

/** Every statement the store runs from here on, and every page it reads the text of. */
function watchReads(store: WorkIntelligenceStore) {
  const db = (store as unknown as { db: DatabaseSync }).db;
  const prepare = db.prepare.bind(db);
  const seen = { statements: [] as string[], textsOf: new Set<string>() };
  vi.spyOn(db, "prepare").mockImplementation((sql) => {
    const statement = prepare(sql);
    const all = statement.all.bind(statement);
    statement.all = (...parameters: unknown[]) => {
      const rows = (all as (...args: unknown[]) => ReturnType<typeof all>)(...parameters);
      seen.statements.push(sql);
      for (const row of rows) if ("sections_json" in row) seen.textsOf.add(String(row.slug));
      return rows;
    };
    return statement;
  });
  return seen;
}

describe("Knowledge pages a context has no room for", () => {
  it("counts every written page once, shown or left out", () => {
    const store = setup();
    const random = randomFrom(659);
    let leftOut = 0;
    for (let number = 0; number < PROJECTS; number += 1) {
      const count = number === 0 ? 0 : Math.floor(random() * 41);
      const slugs = Array.from({ length: count }, (_, index) => DEFAULTS[index] ?? `topic-${index}`);
      const { root, written } = project(
        store,
        `Heron ${number}`,
        slugs.map((slug) => ({
          slug,
          length: random() < 0.6 ? FULL : Math.floor(random() * (random() < 0.5 ? 100 : 2_000)) + 1,
          written: random() < 0.85,
          stale: random() < 0.25,
        })),
      );
      const context = contextOf(store, root);
      expectEveryPageOnce(context, written);
      leftOut += written.length - context.knowledgePages.length;
      const focused = contextOf(store, root, "an unrelated lantern");
      expect(focused.knowledgePages).toEqual([]);
      expectEveryPageOnce(focused, written);
    }
    expect(leftOut).toBeGreaterThan(PROJECTS);
  });

  it("names a page left out, and that it needs a check, also while the state of the pages is rebuilt", () => {
    const store = setup(false);
    const { root, written } = project(store, "Heron", [
      filled("architecture"),
      filled("pitfalls"),
      filled("in-progress"),
      filled("coupon-rules", true),
      filled("rate-rules"),
    ]);
    holdRebuilding(store);
    const context = contextOf(store, root);
    expect(context.pendingRequests.knowledgePagesCompleteness).toBeDefined();
    expect(context.omitted?.find((omission) => omission.section === "knowledgePages")).toEqual({
      section: "knowledgePages",
      count: 2,
      readWith: "work_get_knowledge_page_context",
      reasons: ["預算限制：較低優先頁面"],
      entries: [{ id: "coupon-rules", needsReview: true }],
      ids: ["rate-rules"],
    });
    expectEveryPageOnce(context, written);
  });

  it("counts in one row the pages that had no room and those the whole budget took back", () => {
    const store = setup();
    const { root, written } = project(store, "Heron", [
      filled("architecture"),
      filled("pitfalls"),
      filled("in-progress"),
      filled("coupon-rules", true),
    ]);
    // What a context cannot trim leaves no room for every page.
    const [listed] = store.listProjects();
    store.updateProject(listed!.id, { repositoryUrl: `https://example.com/${"heron-".repeat(1_900)}` });
    const context = contextOf(store, root);
    expect(context.knowledgePages.length).toBeLessThan(3);
    expectEveryPageOnce(context, written);
  });

  it("counts from the snapshot it shows from, when another connection saves a page during the read", () => {
    const directory = makeTemporaryDirectory("work-intelligence-left-out-file-");
    dirs.push(directory);
    const file = join(directory, "db.sqlite");
    const reading = setup(true, file);
    const { root, written } = project(reading, "Heron", [
      filled("architecture"),
      filled("pitfalls"),
      filled("in-progress"),
      filled("coupon-rules"),
    ]);
    const writing = new WorkIntelligenceStore(file);
    stores.push(writing);
    const late = { projectRoot: root, slug: "rate-rules" };
    writing.requestKnowledgePageUpdate({ ...late, title: "Rates", question: "What rates?" });
    const read = writing.getKnowledgePageContext(late);
    if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
    const [source] = writing.listSessions({ limit: 1 });
    const save = () =>
      writing.saveKnowledgePage({
        ...late,
        idempotencyKey: "late",
        reviewToken: read.reviewToken,
        sections: [{ heading: "Notes", content: "Saved in between.", sourceSessionIds: [source!.id] }],
      }).outcome;

    const db = (reading as unknown as { db: DatabaseSync }).db;
    const prepare = db.prepare.bind(db);
    const saved: string[] = [];
    const spy = vi.spyOn(db, "prepare").mockImplementation((sql, ...rest) => {
      // The pages shown have been read, the ones left out not yet.
      if (saved.length === 0 && sql.includes("k.id NOT IN (SELECT value FROM json_each(?))")) saved.push(save());
      return prepare(sql, ...rest);
    });
    const during = contextOf(reading, root);
    spy.mockRestore();

    expect(saved).toEqual(["knowledge_page_saved"]);
    expectEveryPageOnce(during, written);
    const after = contextOf(reading, root);
    expectEveryPageOnce(after, [...written, { slug: "rate-rules", stale: false }]);
    // Asking again with nothing written in between answers the same.
    expect(contextOf(reading, root).omitted).toEqual(after.omitted);
  });

  it("reads no text of a page left out, and nothing more when every page has room", () => {
    const leftOutRead = (statement: string) => statement.includes("k.id NOT IN");
    const store = setup();
    const { root } = project(
      store,
      "Heron",
      ["architecture", "pitfalls", "in-progress", "topic-1", "topic-2"].map((slug) => filled(slug)),
    );
    const full = watchReads(store);
    contextOf(store, root);
    expect(full.statements.filter(leftOutRead)).toHaveLength(1);
    expect([...full.textsOf]).not.toContain("topic-1");
    expect([...full.textsOf]).not.toContain("topic-2");

    const other = setup();
    const roomy = project(other, "Egret", [{ slug: "pitfalls", length: 100, written: true, stale: false }]);
    const short = watchReads(other);
    contextOf(other, roomy.root);
    expect(short.statements.filter(leftOutRead)).toEqual([]);
  });

  it("leaves out nothing, and says nothing, when the pages fill the text exactly", () => {
    const store = setup();
    const { root } = project(store, "Heron", [filled("architecture"), filled("pitfalls"), filled("in-progress")]);
    const context = contextOf(store, root);
    expect(context.knowledgePages).toHaveLength(3);
    expect(context.omitted?.find((omission) => omission.section === "knowledgePages")).toBeUndefined();
  });
});
