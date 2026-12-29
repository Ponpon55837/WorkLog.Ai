import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";

const SLUG = "architecture";
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function newStore(): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  return store;
}

const databaseOf = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

function setup() {
  const root = mkdtempSync(join(tmpdir(), "wi-read-start-"));
  tempDirs.push(root);
  mkdirSync(join(root, "apiary"));
  const projectRoot = canonicalizeProjectRoot(join(root, "apiary"));
  const store = newStore();
  const projectId = store.addProject("Apiary", projectRoot).id;
  store.updateProject(projectId, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1));
  let counter = 0;
  const finalize = (count = 1) =>
    Array.from({ length: count }, () => {
      vi.advanceTimersByTime(60_000);
      counter += 1;
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: `session-${counter}`,
        title: `Session ${counter}`,
        summary: `Summary ${counter}.`,
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error("Expected a finalized Session.");
      vi.advanceTimersByTime(1);
      return result.session.id;
    });
  const read = (from = store) => {
    const result = from.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (result.outcome !== "knowledge_page_context" || !("mode" in result)) throw new Error("Expected a page read.");
    return result;
  };
  const request = () => store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  const save = (key: string, source: string, reviewToken?: string) => {
    const saved = store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key,
      sections: [{ heading: "Hive", content: `Excluders go first (${key}).`, sourceSessionIds: [source] }],
      ...(reviewToken ? { reviewToken } : {}),
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(`Expected a save, got ${saved.outcome}`);
    return saved;
  };
  const addSection = (key: string, source: string) => {
    const saved = store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key,
      reviewToken: read().reviewToken,
      upsertSections: [{ heading: key, content: "Smoke lightly.", sourceSessionIds: [source] }],
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error(`Expected a save, got ${saved.outcome}`);
    return saved;
  };
  const sessionAt = (id: string) =>
    (databaseOf(store).prepare("SELECT completed_at FROM sessions WHERE id = ?").get(id) as { completed_at: string })
      .completed_at;
  return { store, projectRoot, projectId, finalize, read, request, save, addSection, sessionAt };
}

const left = (count: number) =>
  `${count} older Sessions were not read for this first version. They stay unread history.`;

describe("where the first read of a Knowledge page started", () => {
  it("records the earliest Session a cut first read showed, and says how many came before it", () => {
    const { store, finalize, read, request, save, addSection, sessionAt } = setup();
    const ids = finalize(70);
    request();
    const first = read();
    const shown = first.sessions.length;
    const unread = ids.length - shown;
    expect(unread).toBeGreaterThan(0);
    expect(first.notListed).toEqual({ unreadHistory: unread, notes: [expect.stringContaining(`${unread} older`)] });
    expect(first.page).not.toHaveProperty("readFrom");

    const saved = save("first", ids.at(-1)!, first.reviewToken);
    expect(saved.warnings).toEqual([left(unread)]);
    const earliest = ids[unread]!;
    const readFrom = { completedAt: sessionAt(earliest), sessionId: earliest };
    expect(read().page.readFrom).toEqual(readFrom);
    expect(read().page.newSessionCount).toBe(0);
    expect(read()).not.toHaveProperty("notListed");

    // Later versions copy it, whoever writes them and whatever happens to that Session.
    expect(addSection("smoke", ids.at(-1)!).warnings ?? []).not.toContainEqual(expect.stringContaining("older"));
    store.updateKnowledgePage({
      pageId: saved.page.id,
      sections: [{ heading: "Hive", content: "By hand.", sourceSessionIds: [ids.at(-1)!] }],
    });
    request();
    expect(save("again", ids.at(-1)!, read().reviewToken).warnings).toBeUndefined();
    store.setSessionVoid({ sessionId: earliest, voided: true, reason: "Read start fixture." });
    expect(read().page.readFrom).toEqual(readFrom);
    expect(
      databaseOf(store)
        .prepare("SELECT COUNT(DISTINCT read_from_session_id) AS n, COUNT(*) AS all_rows FROM knowledge_page_versions")
        .get(),
    ).toEqual({ n: 1, all_rows: 4 });
  });

  it("starts at the beginning when the first read left nothing out, a section update included", () => {
    const { finalize, read, request, addSection } = setup();
    const [source] = finalize(3);
    request();
    expect(read()).not.toHaveProperty("notListed");

    expect(addSection("first", source!).warnings).not.toContainEqual(expect.stringContaining("older Sessions"));

    expect(read().page.readFrom).toBe("start");
  });

  it("is unknown for a page first written without a read", () => {
    const withoutToken = setup();
    const [first] = withoutToken.finalize();
    withoutToken.request();
    withoutToken.save("no-token", first!);
    expect(withoutToken.read().page.readFrom).toBe("unknown");

    const byHand = setup();
    const [second] = byHand.finalize();
    const requested = byHand.request();
    if (requested.outcome !== "knowledge_page_update_requested") throw new Error(requested.outcome);
    byHand.store.updateKnowledgePage({
      pageId: requested.page.id,
      sections: [{ heading: "Hive", content: "By hand.", sourceSessionIds: [second!] }],
    });
    expect(byHand.read().page.readFrom).toBe("unknown");
  });

  it("leaves a page written before it was stored unknown", () => {
    const { store, finalize, read, request, save } = setup();
    const ids = finalize(2);
    request();
    save("first", ids[0]!, read().reviewToken);
    const db = databaseOf(store);

    undoMigrationsAfter(db, 71);
    db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(db, { timeHashes: null });
    db.exec("COMMIT");

    expect(read().page.readFrom).toBe("unknown");
  });

  it("travels with the page to another machine", () => {
    const { store, projectId, finalize, read, request, save } = setup();
    const ids = finalize(65);
    request();
    save("first", ids.at(-1)!, read().reviewToken);
    const readFrom = read().page.readFrom;
    expect(readFrom).not.toBe("unknown");

    const target = newStore();
    target.importProjectData({
      bundle: JSON.parse(JSON.stringify(store.exportProjectData({ type: "project", projectId }))) as ProjectDataExport,
    });
    target.updateProject(projectId, { status: "tracked" });

    expect(read(target).page.readFrom).toEqual(readFrom);
  });

  it.each(
    (["merge", "newer-wins"] as const).flatMap((strategy) =>
      (["cut into all", "all into cut"] as const).flatMap((direction) =>
        (["neither", "the source", "the target"] as const).map((ahead) => ({ strategy, direction, ahead })),
      ),
    ),
  )(
    "keeps the start of the merged page's latest version: $strategy, $direction, $ahead ahead",
    ({ strategy, direction, ahead }) => {
      // One page, first written twice from the same requested page: one first read was cut, the other showed everything.
      const origin = setup();
      const ids = origin.finalize(65);
      origin.request();
      const copy = () => {
        const store = newStore();
        store.importProjectData({
          bundle: JSON.parse(
            JSON.stringify(origin.store.exportProjectData({ type: "project", projectId: origin.projectId })),
          ) as ProjectDataExport,
        });
        store.updateProject(origin.projectId, { status: "tracked" });
        return store;
      };
      const write = (store: WorkIntelligenceStore, key: string, token?: string) => {
        const saved = store.saveKnowledgePage({
          projectRoot: origin.projectRoot,
          slug: SLUG,
          idempotencyKey: key,
          sections: [{ heading: "Hive", content: `${key}.`, sourceSessionIds: [ids.at(-1)!] }],
          ...(token ? { reviewToken: token } : {}),
        });
        expect(saved.outcome).toBe("knowledge_page_saved");
      };
      const cut = copy();
      const all = copy();
      write(cut, "cut", origin.read(cut).reviewToken);
      for (const id of ids.slice(0, 10)) all.setSessionVoid({ sessionId: id, voided: true, reason: "Fewer." });
      write(all, "all", origin.read(all).reviewToken);
      const [source, target] = direction === "cut into all" ? [cut, all] : [all, cut];
      vi.advanceTimersByTime(60_000);
      if (ahead !== "neither") write(ahead === "the source" ? source : target, "later");
      const starts = [origin.read(cut).page.readFrom, origin.read(all).page.readFrom];
      expect(starts[0]).toMatchObject({ sessionId: expect.any(String) });
      expect(starts[1]).toBe("start");

      const bundle = JSON.parse(
        JSON.stringify(source.exportProjectData({ type: "project", projectId: origin.projectId })),
      ) as ProjectDataExport;
      target.importProjectData({ bundle, strategy });

      const latest = databaseOf(target)
        .prepare("SELECT read_from_session_id AS id FROM knowledge_page_versions ORDER BY version DESC LIMIT 1")
        .get() as { id: string | null };
      const readFrom = origin.read(target).page.readFrom;
      expect(readFrom).toEqual(latest.id === null ? starts[1] : starts[0]);
      expect(target.importProjectData({ bundle, strategy }).changed).toBe(false);
    },
  );
});

describe("reading on in a page never written", () => {
  type Setup = ReturnType<typeof setup>;
  const readOn = ({ store, projectRoot }: Setup, cursor: string) =>
    store.getKnowledgePageContext({ projectRoot, slug: SLUG, cursor });
  const next = (made: Setup, cursor: string) => {
    const result = readOn(made, cursor);
    if (result.outcome !== "knowledge_page_context" || !("mode" in result)) throw new Error(result.outcome);
    return result;
  };
  const idsOf = (read: { sessions: Array<{ id: string }> }) => read.sessions.map(({ id }) => id);

  it("reaches every Session once, newest first, each read saying how many are left", () => {
    const made = setup();
    const ids = made.finalize(150);
    made.request();
    const walked: string[] = [];
    let page = made.read();
    for (;;) {
      walked.push(...idsOf(page));
      const unread = ids.length - walked.length;
      expect(page.notListed?.unreadHistory ?? 0).toBe(unread);
      if (unread === 0) break;
      expect(page.notListed!.notes[0]).toContain(`${unread} older ones are not shown. To read on, call again`);
      page = next(made, page.reviewToken);
    }
    expect(walked).toEqual([...ids].reverse());
    expect(page).not.toHaveProperty("notListed");
    expect(readOn(made, page.reviewToken)).toEqual({
      outcome: "invalid_cursor",
      reason: expect.stringContaining("nothing older") as string,
    });

    const saved = made.save("first", ids[0]!, page.reviewToken);
    expect(saved).not.toHaveProperty("unreadHistory");
    expect(made.read().page).toMatchObject({ readFrom: "start", newSessionCount: 0 });
  });

  it("saves from the second read as from one read of both", () => {
    const made = setup();
    const ids = made.finalize(150);
    made.request();
    const first = made.read();
    // What finishes between the two reads is listed by the second, and the page still answers for the first read only.
    const [newer] = made.finalize();
    const second = next(made, first.reviewToken);
    expect(idsOf(second)[0]).toBe(newer);
    const shown = [...idsOf(first), ...idsOf(second).slice(1)];
    expect(shown).toEqual([...ids].reverse().slice(0, shown.length));

    const saved = made.save("first", ids.at(-1)!, second.reviewToken);
    expect(saved.unreadHistory).toBe(ids.length - shown.length);
    const written = made.read();
    expect(written.page.readFrom).toMatchObject({ sessionId: shown.at(-1) });
    expect(written.page.newSessionCount).toBe(1);
    expect(idsOf(written)).toEqual([newer]);
  });

  it("goes on from the same place when the Session it stopped at is voided", () => {
    const made = setup();
    const ids = made.finalize(150);
    made.request();
    const first = made.read();
    const oldest = idsOf(first).at(-1)!;
    made.store.setSessionVoid({ sessionId: oldest, voided: true, reason: "Fictional void." });
    expect(idsOf(next(made, first.reviewToken))[0]).toBe(ids[ids.indexOf(oldest) - 1]);
  });

  it("refuses a token of another page, of a focused read, of an earlier question or of a page written since", () => {
    const made = setup();
    const ids = made.finalize(70);
    made.request();
    const { projectRoot, store } = made;
    const focused = store.getKnowledgePageContext({ projectRoot, slug: SLUG, query: "hive" });
    if (focused.outcome !== "knowledge_page_context") throw new Error(focused.outcome);
    store.requestKnowledgePageUpdate({ projectRoot, slug: "pitfalls" });
    const other = store.getKnowledgePageContext({ projectRoot, slug: "pitfalls" });
    if (other.outcome !== "knowledge_page_context") throw new Error(other.outcome);
    for (const cursor of ["nothing", focused.reviewToken, other.reviewToken]) {
      expect(readOn(made, cursor)).toEqual({
        outcome: "invalid_cursor",
        reason: expect.stringContaining("Read it again without cursor") as string,
      });
    }
    const first = made.read();
    made.save("first", ids.at(-1)!, first.reviewToken);
    expect(readOn(made, first.reviewToken)).toEqual({
      outcome: "invalid_cursor",
      reason: expect.stringContaining("has been written") as string,
    });
  });
});
