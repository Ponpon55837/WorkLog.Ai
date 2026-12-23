import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  KnowledgePageContext,
  KnowledgePageSection,
  ProjectDataExport,
  SaveKnowledgePageInput,
} from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const SLUG = "architecture";
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const databaseOf = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;
const section = (heading: string, sourceSessionIds: string[], content = `${heading} rule.`): KnowledgePageSection => ({
  heading,
  content,
  sourceSessionIds,
});
const at = (hour: number, minute = 0) => new Date(Date.UTC(2030, 0, 1, hour, minute)).toISOString();

function setup() {
  const root = mkdtempSync(join(tmpdir(), "wi-review-basis-"));
  tempDirs.push(root);
  mkdirSync(join(root, "apiary"));
  const projectRoot = canonicalizeProjectRoot(join(root, "apiary"));
  const store = new WorkIntelligenceStore(join(root, "work.db"));
  stores.push(store);
  const projectId = store.addProject("Apiary", projectRoot).id;
  store.updateProject(projectId, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse(at(12)));
  let counter = 0;
  const tick = () => vi.advanceTimersByTime(1000);
  const finalize = (files: string[] = [], completedAt?: string, extra: Record<string, unknown> = {}) => {
    tick();
    counter += 1;
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: `session-${counter}`,
      title: `Session ${counter}`,
      summary: `Summary ${counter}.`,
      changedFiles: files,
      verification: { status: "passed" },
      ...(completedAt ? { completedAt } : {}),
      ...extra,
    });
    if (result.outcome !== "finalized") throw new Error(`Expected a finalized Session, got ${result.outcome}`);
    tick();
    return result.session.id;
  };
  const read = () => {
    tick();
    const result = store.getKnowledgePageContext({ projectRoot, slug: SLUG });
    if (result.outcome !== "knowledge_page_context") throw new Error(`Expected a read, got ${result.outcome}`);
    return result as KnowledgePageContext;
  };
  const listed = (context = read()) => context.sessions.map(({ id }) => id);
  const mark = (reviewToken: string, throughSessionId?: string) => {
    tick();
    const result = store.markKnowledgePageChecked({
      projectRoot,
      slug: SLUG,
      reviewToken,
      ...(throughSessionId ? { throughSessionId } : {}),
    });
    if (result.outcome !== "knowledge_page_checked") throw new Error(`Expected a check, got ${result.outcome}`);
    return result;
  };
  /** Marks through the last new Session the read listed. */
  const markRead = (context = read()) =>
    mark(context.reviewToken, context.sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1)?.id);
  const pageOf = (slug = SLUG) => {
    const found = store.listKnowledgePages({ projectRoot });
    if (found.outcome !== "knowledge_pages") throw new Error(found.outcome);
    return found.items.find((page) => page.slug === slug)!;
  };
  const state = () => `${pageOf().status}/${pageOf().newSessionCount}`;
  const save = (input: Partial<SaveKnowledgePageInput>) => {
    tick();
    counter += 1;
    const result = store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: `save-${counter}`,
      ...input,
    } as SaveKnowledgePageInput);
    if (result.outcome !== "knowledge_page_saved") throw new Error(`Expected a save, got ${result.outcome}`);
    return result;
  };
  const request = () => store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  const setFiles = (sessionId: string, changedFiles: string[]) => {
    tick();
    store.updateSessionMetadata({ sessionId, changedFiles, changedFilesMode: "replace" });
  };
  /** Every Session the reads list until nothing is left, marking read by read. */
  const drain = () => {
    const given = new Set<string>();
    for (let round = 0; round < 30; round += 1) {
      const context = read();
      const waiting = context.sessions.filter(({ reasons }) => reasons?.some((r) => r === "new" || r === "late"));
      if (waiting.length === 0) break;
      for (const { id } of waiting) given.add(id);
      markRead(context);
    }
    return given;
  };
  const stored = () =>
    databaseOf(store)
      .prepare(
        `SELECT covered_through_completed_at AS c, reviewed_through_revision AS r, review_basis_json AS w
         FROM knowledge_pages WHERE slug = ?`,
      )
      .get(SLUG) as { c: string; r: number; w: string | null };
  /** A page of two sections, A citing a Session of src/a.ts and B one of src/b.ts, checked. */
  const base = () => {
    const a = finalize(["src/a.ts"], at(1));
    const b = finalize(["src/b.ts"], at(1, 1));
    request();
    save({ reviewToken: read().reviewToken, sections: [section("A", [a]), section("B", [b])] });
    mark(read().reviewToken);
    return { a, b };
  };
  const sourcesOf = (heading: string) =>
    pageOf().sections.find((entry) => entry.heading === heading)!.sourceSessionIds ?? [];
  const revisionOf = (id: string) =>
    (databaseOf(store).prepare("SELECT receipt_revision AS e FROM sessions WHERE id = ?").get(id) as { e: number }).e;
  return {
    store,
    projectRoot,
    projectId,
    tick,
    finalize,
    read,
    listed,
    mark,
    markRead,
    pageOf,
    state,
    save,
    request,
    setFiles,
    drain,
    stored,
    base,
    revisionOf,
    sourcesOf,
  };
}

type Env = ReturnType<typeof setup>;
const many = (env: Env, count: number, files: string[], hour: number) =>
  Array.from({ length: count }, (_, index) => env.finalize(files, at(hour, index)));

describe("the basis a Knowledge page's progress is judged against", () => {
  it("works out a read's basis once, and reads the project's Sessions once when some came back, else not", () => {
    const { store, finalize, read, markRead, save, request, setFiles } = setup();
    const source = finalize(["src/a.ts"]);
    request();
    save({ reviewToken: read().reviewToken, sections: [section("A", [source])] });
    const counted = (run: () => unknown) => {
      const prepare = vi.spyOn(databaseOf(store), "prepare");
      run();
      const statements = prepare.mock.calls.map(([sql]) => sql.replace(/\s+/g, " "));
      prepare.mockRestore();
      return {
        cited: statements.filter((sql) => sql.startsWith("SELECT s.id, s.changed_files_json")).length,
        project: statements.filter((sql) => sql.startsWith("SELECT id, completed_at, receipt_revision")).length,
      };
    };
    const passed = finalize(["src/b.ts"]);
    // Nothing completed between `h` and the reviewed revision yet, so a wider basis needs no project read.
    setFiles(source, ["src/a.ts", "src/c.ts"]);
    expect(counted(read)).toEqual({ cited: 1, project: 0 });

    markRead();
    setFiles(source, ["src/a.ts", "src/b.ts", "src/c.ts"]);
    expect(counted(read)).toEqual({ cited: 1, project: 1 });
    expect(read().sessions.map(({ id }) => id)).toContain(passed);
  });

  it("two readers: the earlier token does not pass a Session neither read listed", () => {
    const env = setup();
    env.base();
    many(env, 60, ["src/a.ts"], 5);
    const first = env.read();
    const second = env.read();
    const unseen = env.finalize(["src/a.ts"], at(5, 58));
    env.markRead(second);

    env.markRead(first);

    expect(env.state()).toMatch(/^has_new_data/);
    expect(env.drain()).toContain(unseen);
  });

  it("a basis that changed and changed back does not let an old token advance", () => {
    const env = setup();
    const { b } = env.base();
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    env.drain();
    const old = env.read();
    env.setFiles(b, ["src/b.ts"]);
    const unrelated = env.finalize(["src/z.ts"], at(1));
    env.mark(env.read().reviewToken);
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    expect(env.state()).toBe("has_new_data/1");

    env.mark(old.reviewToken);

    expect(env.state()).toBe("has_new_data/1");
    expect(env.listed()).toContain(unrelated);
  });

  it.each([
    ["with a basis", false],
    ["on an upgraded page without one", true],
  ])("a source changed after the read keeps the mark from advancing, %s", (_, upgraded) => {
    const env = setup();
    const { b } = env.base();
    if (upgraded) databaseOf(env.store).exec("UPDATE knowledge_pages SET review_basis_json = NULL");
    const x = env.finalize(["src/z.ts"], at(1));
    const context = env.read();
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    const before = env.stored();

    const marked = env.mark(context.reviewToken);

    expect(marked.warnings).toHaveLength(1);
    expect(env.stored()).toEqual(before);
    expect(env.listed()).toContain(x);
  });

  it("the receipt token of a section update marks; the read token does not", () => {
    const env = setup();
    env.base();
    const y = env.finalize(["src/a.ts"], at(13));
    const context = env.read();
    const saved = env.save({ reviewToken: context.reviewToken, upsertSections: [section("Y", [y])] });

    expect(
      env.store.markKnowledgePageChecked({
        projectRoot: env.projectRoot,
        slug: SLUG,
        reviewToken: context.reviewToken,
        throughSessionId: y,
      }).outcome,
    ).toBe("invalid_review_token");
    expect(env.state()).toBe("has_new_data/1");

    expect(env.mark(saved.reviewToken!, y).warnings).toBeUndefined();
    expect(env.state()).toBe("fresh/0");
  });

  it.each([
    ["without a cursor", false],
    ["with a cursor", true],
  ])("a receipt token issued after a source changed does not advance, %s", (_, cursor) => {
    const env = setup();
    const { a, b } = env.base();
    const x = env.finalize(["src/z.ts"], at(1));
    const y = env.finalize(["src/q.ts"], at(13));
    const context = env.read();
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    const saved = env.save({
      reviewToken: context.reviewToken,
      upsertSections: [section("A", [a], "Again.")],
      ...(cursor ? { checkedThroughSessionId: y } : {}),
    });

    env.mark(saved.reviewToken!);

    expect(env.listed()).toContain(x);
    expect(env.state()).toMatch(/^has_new_data/);
  });

  it("a receipt token issued after another reader advanced does not advance", () => {
    const env = setup();
    const { a } = env.base();
    many(env, 60, ["src/a.ts"], 5);
    const context = env.read();
    env.finalize(["src/a.ts"], at(5, 58));
    env.finalize(["src/a.ts"], at(5, 58));
    env.markRead(env.read());
    const saved = env.save({ reviewToken: context.reviewToken, upsertSections: [section("A", [a], "Again.")] });
    const before = env.stored();

    const marked = env.mark(saved.reviewToken!);

    expect(marked.warnings).toHaveLength(1);
    expect(env.stored()).toEqual(before);
  });

  it("a receipt token issued before the returned Sessions were all listed loses none", () => {
    const env = setup();
    const { a, b } = env.base();
    const returned = many(env, 90, ["src/z.ts"], 2);
    env.finalize(["src/a.ts"], at(13));
    env.drain();
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    const context = env.read();
    const saved = env.save({ reviewToken: context.reviewToken, upsertSections: [section("A", [a], "Again.")] });

    env.mark(saved.reviewToken!);

    const given = env.drain();
    for (const id of returned) expect(new Set([...env.listed(context), ...given])).toContain(id);
  });

  it("a receipt token of a read that listed none of the returned Sessions does not advance", () => {
    const env = setup();
    const { a, b } = env.base();
    const returned = many(env, 3, ["src/z.ts"], 2);
    env.finalize(["src/a.ts"], at(13));
    env.drain();
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    env.tick();
    const focused = env.store.getKnowledgePageContext({
      projectRoot: env.projectRoot,
      slug: SLUG,
      headings: ["A"],
    });
    if (focused.outcome !== "knowledge_page_context") throw new Error(focused.outcome);
    const saved = env.save({ reviewToken: focused.reviewToken, upsertSections: [section("A", [a], "Again.")] });

    env.mark(saved.reviewToken!);

    expect(env.state()).toBe("has_new_data/3");
    expect(env.listed()).toEqual(expect.arrayContaining(returned));
  });

  /** The retry token of a save that lost to another writer's section update, then that save made again with it. */
  const retried = (env: Env, stale: string, sourceId: string) => {
    const other = env.store.getKnowledgePageContext({ projectRoot: env.projectRoot, slug: SLUG, headings: ["B"] });
    if (other.outcome !== "knowledge_page_context") throw new Error(other.outcome);
    env.save({ reviewToken: other.reviewToken, upsertSections: [section("B", env.sourcesOf("B"), "Theirs.")] });
    const upsertSections = [section("A", [sourceId], "Mine.")];
    env.tick();
    const conflict = env.store.saveKnowledgePage({
      projectRoot: env.projectRoot,
      slug: SLUG,
      idempotencyKey: "lost",
      reviewToken: stale,
      upsertSections,
    });
    if (conflict.outcome !== "version_conflict" || !conflict.reviewToken) throw new Error(conflict.outcome);
    return env.save({ reviewToken: conflict.reviewToken, upsertSections });
  };

  it("a retry token does not list the returned Sessions its read left out", () => {
    const env = setup();
    const { a, b } = env.base();
    const returned = many(env, 90, ["src/z.ts"], 2);
    env.finalize(["src/a.ts"], at(13));
    env.drain();
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    const context = env.read();

    const saved = retried(env, context.reviewToken, a);
    env.mark(saved.reviewToken!);

    const given = env.drain();
    for (const id of returned) expect(new Set([...env.listed(context), ...given])).toContain(id);
  });

  it("a retry token of a read whose basis has changed moves nothing and says so", () => {
    const env = setup();
    const { a } = env.base();
    const x = env.finalize(["src/z.ts"], at(1));
    env.mark(env.read().reviewToken);
    const context = env.read();
    env.setFiles(a, ["src/a.ts", "src/z.ts"]);

    const saved = retried(env, context.reviewToken, a);
    const marked = env.mark(saved.reviewToken!);

    expect(marked.warnings).toEqual([expect.stringContaining("changed after that read")]);
    expect(env.listed()).toContain(x);
  });

  it("says why nothing moved when a mark leaves returned Sessions to list", () => {
    const env = setup();
    const { b } = env.base();
    many(env, 90, ["src/z.ts"], 2);
    env.finalize(["src/a.ts"], at(13));
    env.drain();
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);

    const marked = env.mark(env.read().reviewToken);

    expect(marked.warnings).toEqual([expect.stringContaining("not listed yet")]);
  });

  it.each(["the Session", "its project"])("keeps no Session of another project: deleting %s leaves no id", (gone) => {
    const env = setup();
    const { a } = env.base();
    const root = join(dirname(env.projectRoot), "orchard");
    mkdirSync(root);
    const other = env.store.addProject("Orchard", canonicalizeProjectRoot(root));
    env.store.updateProject(other.id, { status: "tracked" });
    env.tick();
    const finished = env.store.finalizeSession({
      projectRoot: canonicalizeProjectRoot(root),
      idempotencyKey: "other",
      title: "Other",
      summary: "Synthetic.",
      verification: { status: "passed" },
    });
    if (finished.outcome !== "finalized") throw new Error(finished.outcome);
    const linked = finished.session.id;
    env.store.linkSessions({ sessionId: a, relatedSessionId: linked, relation: "related", linked: true });
    env.save({ reviewToken: env.read().reviewToken, sections: [section("A", [a])] });

    expect(env.stored().w).not.toContain(linked);
    if (gone === "its project") env.store.deleteProject(other.id, "Orchard");
    else {
      env.store.setSessionVoid({ sessionId: linked, voided: true, reason: "Fixture." });
      env.store.deleteSession(linked);
    }
    expect(env.stored().w).not.toContain(linked);
  });

  it("a Web edit while Sessions are returned moves only the position", () => {
    const env = setup();
    const { a, b } = env.base();
    const x = env.finalize(["src/z.ts"], at(1));
    env.mark(env.read().reviewToken);
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    const before = env.stored();

    env.tick();
    env.store.updateKnowledgePage({ pageId: env.pageOf().id, sections: [section("A", [a]), section("B", [b])] });

    const after = env.stored();
    expect(after.r).toBe(before.r);
    expect(after.c).toBe(new Date().toISOString());
    // The basis and `w` stay: only a whole read checks the changed source.
    expect(JSON.parse(after.w!)).toEqual(JSON.parse(before.w!));
    expect((JSON.parse(after.w!) as { w: number }).w).toBeLessThan(env.revisionOf(b));
    expect(env.listed()).toContain(x);
  });

  it("a section update without a cursor stores the basis its read was judged by, and nothing else", () => {
    const env = setup();
    env.base();
    const y = env.finalize(["src/y.ts"], at(13));
    const before = env.stored();

    env.save({ reviewToken: env.read().reviewToken, upsertSections: [section("Y", [y])] });

    const after = env.stored();
    expect({ c: after.c, r: after.r }).toEqual({ c: before.c, r: before.r });
    // What only the new source makes related still returns.
    expect((JSON.parse(after.w!) as { files: string[] }).files).toEqual(["src/a.ts", "src/b.ts"]);
  });

  it("returns a Session recorded after the page was written, earlier than its start, when a source gains its file", () => {
    const env = setup();
    const { b } = env.base();
    const x = env.finalize(["src/z.ts"], at(0));
    env.mark(env.read().reviewToken);
    expect(env.state()).toBe("fresh/0");

    env.setFiles(b, ["src/b.ts", "src/z.ts"]);

    expect(env.state()).toBe("has_new_data/1");
    expect(env.listed()).toContain(x);
  });

  it("does not return the unread history of the first read", () => {
    const env = setup();
    const unread = many(env, 3, ["src/z.ts"], 2);
    many(env, 60, ["src/a.ts"], 3);
    const b = env.finalize(["src/b.ts"], at(5));
    env.request();
    env.save({ reviewToken: env.read().reviewToken, sections: [section("B", [b])] });
    env.mark(env.read().reviewToken);

    env.setFiles(b, ["src/b.ts", "src/z.ts", "src/a.ts"]);

    const listed = env.listed();
    for (const id of unread) expect(listed).not.toContain(id);
  });

  it.each([
    [59, 1],
    [60, 1],
    [61, 2],
    [120, 2],
    [200, 4],
    [201, 4],
  ])("returned Sessions page through %d without loss or repeat", (count, rounds) => {
    const env = setup();
    const { b } = env.base();
    const returned = many(env, count, ["src/z.ts"], 2);
    env.finalize(["src/a.ts"], at(13));
    env.drain();
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    expect(env.state()).toBe(`has_new_data/${count}`);

    const seen: string[] = [];
    let used = 0;
    for (; used < 10; used += 1) {
      const context = env.read();
      const late = context.sessions.filter(({ reasons }) => reasons?.includes("late")).map(({ id }) => id);
      if (late.length === 0) break;
      seen.push(...late);
      env.mark(context.reviewToken);
    }

    expect(seen).toEqual(returned);
    expect(used).toBe(rounds);
    expect(env.state()).toBe("fresh/0");
  });

  it("pages through dropped citations without giving one again", () => {
    const env = setup();
    const { a } = env.base();
    const dropped = many(env, 80, ["src/c.ts"], 0);
    env.save({
      reviewToken: env.read().reviewToken,
      sections: Array.from({ length: 8 }, (_, index) =>
        section(`C${index}`, dropped.slice(index * 10, index * 10 + 10)),
      ).concat(section("A", [a])),
    });
    env.drain();
    const cited = env.finalize(["src/c.ts"], at(13));
    // Saved without a token: the content drops the citations and the stored basis still has them.
    env.save({ sections: [section("A", [a]), section("C", [cited])] });

    const seen: string[] = [];
    for (let round = 0; round < 6; round += 1) {
      const context = env.read();
      seen.push(...context.sessions.filter(({ reasons }) => reasons?.includes("late")).map(({ id }) => id));
      env.markRead(context);
    }

    expect(seen.filter((id) => dropped.includes(id)).sort()).toEqual([...dropped].sort());
    expect(env.state()).toBe("fresh/0");
  });

  it.each([
    ["files", { changedFiles: ["src/z.ts"] }],
    ["a link", { changedFiles: ["src/q.ts"] }],
  ])("an in-place completion that adds %s brings back the earlier Session", (kind, completion) => {
    const env = setup();
    const other = env.finalize(["src/a.ts"], at(1));
    env.request();
    env.save({ reviewToken: env.read().reviewToken, sections: [section("A", [other]), section("B", [other])] });
    env.mark(env.read().reviewToken);
    const x = env.finalize(["src/z.ts"], at(0));
    const open = { projectRoot: env.projectRoot, idempotencyKey: "open", title: "Open", summary: "Open." };
    env.tick();
    const start = env.store.finalizeSession({ ...open, changedFiles: [], verification: { status: "in_progress" } });
    if (start.outcome !== "finalized") throw new Error(start.outcome);
    env.mark(env.read().reviewToken);
    // The unfinished record is cited before it is completed.
    env.save({ reviewToken: env.read().reviewToken, upsertSections: [section("B", [other, start.session.id])] });
    env.mark(env.read().reviewToken);
    expect(env.listed()).not.toContain(x);
    const before = env.revisionOf(x);

    env.tick();
    env.store.finalizeSession({
      ...open,
      summary: "Done.",
      ...completion,
      verification: { status: "passed" },
      ...(kind === "a link" ? { relatedSessionIds: [x] } : {}),
    });

    expect(env.listed()).toContain(x);
    expect(env.revisionOf(x)).toBe(before);
  });

  it("a source change on one page does not relist on another", () => {
    const env = setup();
    const { a, b } = env.base();
    env.finalize(["src/z.ts"], at(0));
    env.store.requestKnowledgePageUpdate({ projectRoot: env.projectRoot, slug: "pitfalls" });
    env.tick();
    const other = env.store.getKnowledgePageContext({ projectRoot: env.projectRoot, slug: "pitfalls" });
    if (other.outcome !== "knowledge_page_context") throw new Error(other.outcome);
    env.store.saveKnowledgePage({
      projectRoot: env.projectRoot,
      slug: "pitfalls",
      idempotencyKey: "other",
      reviewToken: other.reviewToken,
      sections: [section("A", [a])],
    });
    env.mark(env.read().reviewToken);

    env.setFiles(b, ["src/b.ts", "src/z.ts"]);

    expect([env.pageOf().newSessionCount, env.pageOf("pitfalls").newSessionCount]).toEqual([1, 0]);
  });

  it("deleting a cited Session leaves no id or path of it in the basis and keeps what was pending", () => {
    const env = setup();
    const { b } = env.base();
    const gone = env.finalize(["src/gone.ts", "src/a.ts"], at(13));
    env.save({ reviewToken: env.read().reviewToken, upsertSections: [section("A", [gone])] });
    env.markRead();
    const x = env.finalize(["src/b.ts"], at(1));
    expect(env.state()).toBe("has_new_data/1");

    env.store.setSessionVoid({ sessionId: gone, voided: true, reason: "Fixture." });
    env.store.deleteSession(gone);

    const basis = JSON.parse(env.stored().w!) as { cited: string[]; files: string[] };
    expect(basis.cited).toEqual([b]);
    expect(basis.files).toEqual(["src/b.ts"]);
    expect(env.listed()).toContain(x);
  });

  it("deleting the only sourced Session of a section brings back the earlier ones", () => {
    const env = setup();
    const { b } = env.base();
    const earlier = many(env, 3, ["src/q.ts"], 0);
    env.mark(env.read().reviewToken);
    const stale = env.read();
    expect(env.state()).toBe("fresh/0");

    env.store.setSessionVoid({ sessionId: b, voided: true, reason: "Fixture." });
    env.store.deleteSession(b);

    expect(env.listed()).toEqual(expect.arrayContaining(earlier));
    expect(env.mark(stale.reviewToken).warnings).toHaveLength(1);
  });

  it("does not bring back earlier unrelated Sessions when a citation changes (a documented limit)", () => {
    const env = setup();
    const { a } = env.base();
    const x = env.finalize(["src/z.ts"], at(0));
    env.mark(env.read().reviewToken);
    const z = env.finalize(["src/z.ts"], at(13));
    env.save({ reviewToken: env.read().reviewToken, sections: [section("A", [a]), section("Z", [z])] });
    env.drain();

    expect(env.listed()).not.toContain(x);
  });

  it("takes a section whose only source has a confirmed empty list as lacking evidence", () => {
    const env = setup();
    const empty = env.finalize([], at(1), { changedFileChanges: [] });
    env.tick();
    env.store.updateSessionMetadata({ sessionId: empty, changedFiles: [], changedFilesMode: "replace" });
    env.request();
    env.save({ reviewToken: env.read().reviewToken, sections: [section("A", [empty])] });
    env.drain();

    env.finalize(["src/z.ts"], at(0));

    expect(env.state()).toBe("has_new_data/1");
  });

  it("counts unrelated Sessions by what the page's sources can show, without holding the revision", () => {
    const full = setup();
    full.base();
    full.finalize(["src/z.ts"], at(0));
    expect(full.read().notListed).toMatchObject({ confirmedUnrelated: 1 });
    expect(full.read().notListed).not.toHaveProperty("partialEvidence");
    expect(full.state()).toBe("fresh/0");

    const partial = setup();
    const a = partial.finalize(["src/a.ts"], at(1));
    const unknown = partial.finalize([], at(1, 1), { changedFiles: undefined });
    partial.request();
    partial.save({ reviewToken: partial.read().reviewToken, sections: [section("A", [a, unknown])] });
    partial.drain();
    partial.finalize(["src/z.ts"], at(0));
    const context = partial.read();
    expect(context.notListed).toMatchObject({ partialEvidence: 1 });
    expect(context.notListed).not.toHaveProperty("confirmedUnrelated");
    const revision = partial.stored().r;
    partial.mark(context.reviewToken);
    expect(partial.stored().r).toBeGreaterThan(revision);
  });

  it("leaves the 201st arrival unchecked", () => {
    const env = setup();
    env.base();
    const late = Array.from({ length: 201 }, (_, index) => env.finalize(["src/a.ts"], at(0, index % 60)));
    const context = env.read();
    env.mark(context.reviewToken);

    const given = new Set([...env.listed(context), ...env.drain()]);

    for (const id of late) expect(given).toContain(id);
    expect(env.state()).toBe("fresh/0");
  });

  it("lists a Session of the position's own instant that was recorded later under a smaller id", () => {
    const env = setup();
    env.base();
    env.finalize(["src/a.ts"], at(13));
    env.drain();
    const later = env.finalize(["src/a.ts"], at(13));
    databaseOf(env.store).exec(
      "UPDATE knowledge_pages SET covered_through_session_id = 'ffffffff-ffff-ffff-ffff-ffffffffffff'",
    );

    expect(env.state()).toBe("has_new_data/1");
    expect(env.listed()).toContain(later);
  });
});

describe("a Session whose own files change", () => {
  const importFiles = (env: Env, id: string, files: string[]) => {
    env.tick();
    const bundle = JSON.parse(
      JSON.stringify(env.store.exportProjectData({ type: "project", projectId: env.projectId })),
    ) as ProjectDataExport;
    for (const row of bundle.tables.sessions) {
      if (row.id !== id) continue;
      row.changed_files_json = JSON.stringify(files);
      row.changed_files_confirmed = 1;
      row.updated_at = row.content_updated_at = new Date().toISOString();
    }
    // Only the Session is changed here: an edited file would not have stopped the page before it, as an export does.
    bundle.tables.knowledge_pages = [];
    bundle.tables.knowledge_page_versions = [];
    env.store.importProjectData({ bundle, strategy: "newer-wins" });
  };

  it.each([
    ["a metadata update", (env: Env, id: string, files: string[]) => env.setFiles(id, files)],
    ["an import", importFiles],
  ])("moves its receipt revision through %s only when the set differs", (_, change) => {
    const env = setup();
    env.base();
    const x = env.finalize(["src/z.ts", "src/y.ts"], at(0));
    env.mark(env.read().reviewToken);
    const before = env.revisionOf(x);

    change(env, x, ["src/y.ts", "src/z.ts"]);
    expect(env.revisionOf(x)).toBe(before);
    change(env, x, ["src/a.ts"]);

    expect(env.revisionOf(x)).toBeGreaterThan(before);
    expect(env.listed()).toContain(x);
  });

  it("moves it when an empty list stops being unknown, and not for a voided one", () => {
    const env = setup();
    const unknown = env.finalize([], at(0), { changedFiles: undefined });
    const before = env.revisionOf(unknown);
    env.setFiles(unknown, []);
    expect(env.revisionOf(unknown)).toBeGreaterThan(before);

    const voided = env.finalize(["src/z.ts"], at(0));
    env.store.setSessionVoid({ sessionId: voided, voided: true, reason: "Fixture." });
    const kept = env.revisionOf(voided);
    env.setFiles(voided, ["src/a.ts"]);
    expect(env.revisionOf(voided)).toBe(kept);
  });
});

/** A page never written over 100 Sessions of their own files, the newest also of src/a.ts; `ids` oldest first. */
function unwritten() {
  const env = setup();
  const ids = Array.from({ length: 100 }, (_, index) =>
    env.finalize([index === 99 ? "src/a.ts" : `src/f${index}.ts`], at(1, index * 2)),
  );
  env.request();
  return { ...env, ids, source: ids[99]! };
}

const markThrough = (env: Env, reviewToken: string, throughSessionId: string) => {
  env.tick();
  return env.store.markKnowledgePageChecked({
    projectRoot: env.projectRoot,
    slug: SLUG,
    reviewToken,
    throughSessionId,
  });
};
/** How often each Session is given until none waits. */
const givenTimes = (env: Env) => {
  const times = new Map<string, number>();
  let rounds = 0;
  for (; rounds < 8 && env.state().startsWith("has_new"); rounds += 1) {
    const context = env.read();
    for (const { id, reasons } of context.sessions) {
      if (reasons?.some((r) => r === "new" || r === "late")) times.set(id, (times.get(id) ?? 0) + 1);
    }
    env.markRead(context);
  }
  return { times, rounds };
};

describe("a cursor before the page's position", () => {
  const passed = () => {
    const env = setup();
    env.base();
    const first = env.finalize(["src/a.ts"], at(2));
    env.finalize(["src/a.ts"], at(4));
    env.markRead();
    return { ...env, first };
  };

  it("moves nothing and keeps the late Session", () => {
    const env = passed();
    env.finalize(["src/a.ts"], at(1, 30));
    const late = env.finalize(["src/a.ts"], at(3));
    const context = env.read();
    const before = env.stored();

    expect(markThrough(env, context.reviewToken, env.first)).toMatchObject({
      outcome: "invalid_cursor",
      reason: "throughSessionId is before the page's check position, so nothing was written.",
    });
    expect(env.stored()).toEqual(before);
    expect(env.listed()).toContain(late);
  });

  it("stores a section update's content and does not advance", () => {
    const env = passed();
    const source = env.finalize(["src/y.ts"], at(1, 30));
    const context = env.read();
    const before = env.stored();

    const saved = env.save({
      reviewToken: context.reviewToken,
      upsertSections: [section("Y", [source])],
      checkedThroughSessionId: env.first,
    });

    expect(saved.warnings).toEqual([expect.stringContaining("not advanced")]);
    expect(saved.page.version).toBe(2);
    expect(env.stored()).toEqual(before);
  });

  it.each(["moved later", "moved later and voided"])("ignores the label Session, %s", (what) => {
    const env = setup();
    env.base();
    const label = env.finalize(["src/a.ts"], at(2));
    env.markRead();
    env.tick();
    env.store.updateSessionMetadata({ sessionId: label, completedAt: at(20) });
    if (what !== "moved later") env.store.setSessionVoid({ sessionId: label, voided: true, reason: "Fixture." });
    const next = env.finalize(["src/a.ts"], at(3));

    expect(markThrough(env, env.read().reviewToken, next)).toMatchObject({ outcome: "knowledge_page_checked" });
  });

  it("does not merge returned Sessions", () => {
    const env = setup();
    const { b } = env.base();
    many(env, 90, ["src/z.ts"], 0);
    env.markRead();
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    const context = env.read();
    const before = env.stored();

    expect(markThrough(env, context.reviewToken, context.sessions[0]!.id)).toMatchObject({ outcome: "invalid_cursor" });
    expect(env.stored()).toEqual(before);
  });
});

describe("a first version's position and revision", () => {
  const firstUpdate = (env: ReturnType<typeof unwritten>, reviewToken: string, checkedThroughSessionId?: string) =>
    env.save({
      reviewToken,
      upsertSections: [section("A", [env.source])],
      ...(checkedThroughSessionId ? { checkedThroughSessionId } : {}),
    });

  it("by a section update without a cursor keeps the shown Sessions new and the older ones unread", () => {
    const env = unwritten();

    firstUpdate(env, env.read().reviewToken);

    expect(env.state()).toBe("has_new_data/60");
    env.save({ reviewToken: env.read().reviewToken, sections: [section("A", [env.source])] });
    expect(env.state()).toBe("fresh/0");
    env.setFiles(env.source, ["src/a.ts", "src/f3.ts"]);
    expect(env.state()).toBe("fresh/0");
  });

  it("lists a Session backfilled before the start between the read and the first save as late", () => {
    const env = unwritten();
    const context = env.read();
    const late = env.finalize(["src/a.ts"], at(1, 21));

    firstUpdate(env, context.reviewToken);

    expect(env.state()).toBe("has_new_data/61");
    env.save({ reviewToken: env.read().reviewToken, sections: [section("A", [env.source])] });
    const { times } = givenTimes(env);
    expect(times.get(late)).toBe(1);
    expect(env.ids.slice(0, 40).filter((id) => times.has(id))).toEqual([]);
  });

  it("does not turn unread history into new data for a cursor before the read start", () => {
    const env = unwritten();

    firstUpdate(env, env.read().reviewToken, env.ids[5]);

    expect(env.state()).toBe("has_new_data/60");
  });

  it("receives an unread-history Session again when its files change", () => {
    const env = unwritten();
    firstUpdate(env, env.read().reviewToken);
    env.save({ reviewToken: env.read().reviewToken, sections: [section("A", [env.source])] });
    givenTimes(env);

    env.setFiles(env.ids[3]!, ["src/a.ts"]);

    expect(env.listed()).toContain(env.ids[3]);
  });
});

describe("a voided cited Session", () => {
  it("keeps later Sessions pending, and restoring it does not relist what was listed meanwhile", () => {
    const env = setup();
    const { b } = env.base();
    env.tick();
    env.store.setSessionVoid({ sessionId: b, voided: true, reason: "Fixture." });
    // Backfilled before the position, so only the basis decides whether it waits.
    const late = env.finalize(["src/z.ts"], at(0));

    expect(env.state()).toBe("has_new_data/1");
    expect(env.read().notListed?.confirmedUnrelated).toBeUndefined();
    expect(givenTimes(env).times.get(late)).toBe(1);

    env.tick();
    env.store.setSessionVoid({ sessionId: b, voided: false });
    expect(env.state()).toBe("fresh/0");
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    expect(env.state()).toBe("fresh/0");
  });
});

describe("a section update whose read no longer describes the page", () => {
  const stale = () => {
    const env = setup();
    const { a, b } = env.base();
    return { ...env, a, b };
  };

  it("warns without a cursor too", () => {
    const env = stale();
    const context = env.read();
    env.setFiles(env.a, ["src/c.ts"]);
    const before = env.stored();

    const saved = env.save({ reviewToken: context.reviewToken, upsertSections: [section("A", [env.a], "New rule.")] });

    expect(saved.warnings).toEqual([expect.stringContaining("not advanced")]);
    expect(env.stored()).toEqual(before);
  });

  it.each(["a section update", "a mark"])("stores or checks with a warning for %s behind another reader", (how) => {
    const env = stale();
    const first = env.finalize(["src/a.ts"], at(2));
    const context = env.read();
    env.finalize(["src/a.ts"], at(4));
    env.markRead();
    const before = env.stored();

    const result =
      how === "a mark"
        ? markThrough(env, context.reviewToken, first)
        : env.save({
            reviewToken: context.reviewToken,
            upsertSections: [section("A", [env.a], "New rule.")],
            checkedThroughSessionId: first,
          });

    expect(result).toMatchObject({
      outcome: how === "a mark" ? "knowledge_page_checked" : "knowledge_page_saved",
      warnings: [expect.stringContaining("not advanced")],
    });
    expect(env.stored()).toEqual(before);
  });
});

describe("a Web edit that changes the cited sources", () => {
  const webEdit = (env: Env, sections: KnowledgePageSection[]) => {
    env.tick();
    env.store.updateKnowledgePage({ pageId: env.pageOf().id, sections });
  };
  /** The two sections of `base`, and four more that cite `cited` twenty each. */
  const withQuotes = (a: string, b: string, cited: string[] = []) => [
    section("A", [a]),
    section("B", [b]),
    ...[0, 20, 40, 60].filter(() => cited.length > 0).map((from) => section(`Q${from}`, cited.slice(from, from + 20))),
  ];

  it.each(["unread", "listed and marked"])("gives 80 %s Sessions once in all when it uncites them", (what) => {
    const env = setup();
    const { a, b } = env.base();
    const cited = many(env, 80, ["src/a.ts"], 2);
    if (what !== "unread") givenTimes(env);

    webEdit(env, withQuotes(a, b, cited));
    webEdit(env, withQuotes(a, b));

    const given: string[] = [];
    for (let round = 0; round < 3; round += 1) {
      const context = env.read();
      given.push(...context.sessions.map(({ id }) => id));
      env.markRead(context);
    }
    // Never read, so relevance takes them over once; read and marked, they are judged already.
    expect(given.sort()).toEqual(what === "unread" ? [...cited].sort() : []);
    expect([env.state(), env.listed()]).toEqual(["fresh/0", []]);
  });

  it("changes nothing to be read when only the text changes, or when nothing is cited of what was recorded", () => {
    const env = setup();
    const { a, b } = env.base();
    many(env, 80, ["src/a.ts"], 2);

    webEdit(env, [section("A", [a], "Reworded."), section("B", [b])]);

    expect(env.state()).toBe("fresh/0");
  });

  it("does not give a cited Session again however often it is uncited and cited", () => {
    const env = setup();
    const { a, b } = env.base();
    const other = env.finalize(["src/a.ts"], at(2));
    givenTimes(env);
    const both = [section("A", [a, other]), section("B", [b])];
    webEdit(env, both);

    for (let round = 0; round < 3; round += 1) {
      webEdit(env, [section("A", [a]), section("B", [b])]);
      expect(env.state()).toBe("fresh/0");
      webEdit(env, both);
      expect(env.state()).toBe("fresh/0");
    }
  });

  it("lists a Session that waited while its relating source was removed and put back", () => {
    const env = setup();
    const { a, b } = env.base();
    const x = env.finalize(["src/z.ts"], at(0));
    env.markRead();
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);

    webEdit(env, [section("A", [a])]);
    webEdit(env, [section("A", [a]), section("B", [b])]);

    expect(givenTimes(env).times.get(x)).toBe(1);
  });

  it.each(["marked past it", "not yet read"])("lists a late Session %s that an added source relates to", (what) => {
    const env = setup();
    const { a, b } = env.base();
    const source = env.finalize(["src/n.ts"], at(7));
    givenTimes(env);
    const late = env.finalize(["src/n.ts"], at(3));
    if (what === "marked past it") env.markRead();

    webEdit(env, [section("A", [a]), section("B", [b]), section("N", [source])]);

    expect(givenTimes(env).times.get(late)).toBe(1);
  });

  it("lists once a Session whose files changed while it was cited", () => {
    const env = setup();
    const { a, b } = env.base();
    const other = env.finalize(["src/a.ts"], at(2));
    env.save({ reviewToken: env.read().reviewToken, sections: [section("A", [a, other]), section("B", [b])] });
    givenTimes(env);
    env.setFiles(other, ["src/a.ts", "src/c.ts"]);

    webEdit(env, [section("A", [a]), section("B", [b])]);

    expect(givenTimes(env).times.get(other)).toBe(1);
  });

  it.each(["a Web edit that keeps it", "a finalize that maintains the page"])(
    "lists a Session whose files changed while it was cited, uncited after %s",
    (between) => {
      const env = setup();
      const { a, b } = env.base();
      const other = env.finalize(["src/c.ts"], at(1, 2));
      const cited = [section("A", [a, other]), section("B", [b])];
      env.save({ reviewToken: env.read().reviewToken, sections: cited });
      givenTimes(env);
      env.setFiles(other, ["src/a.ts"]);

      if (between.startsWith("a Web edit")) webEdit(env, cited);
      else env.finalize(["src/unrelated.ts"], undefined, { maintainedKnowledgePages: [SLUG] });
      webEdit(env, [section("A", [a]), section("B", [b])]);

      expect(env.drain()).toContain(other);
    },
  );

  it("does not list it once a read has listed the change", () => {
    const env = setup();
    const { a, b } = env.base();
    const other = env.finalize(["src/c.ts"], at(1, 2));
    const cited = [section("A", [a, other]), section("B", [b])];
    env.save({ reviewToken: env.read().reviewToken, sections: cited });
    givenTimes(env);
    env.setFiles(other, ["src/a.ts"]);
    const context = env.read();
    expect(context.sessions.find(({ id }) => id === other)?.reasons).toEqual(["source_changed"]);
    env.mark(context.reviewToken);

    webEdit(env, [section("A", [a]), section("B", [b])]);

    expect(env.state()).toBe("fresh/0");
  });

  it("still acknowledges the maintaining Session after a read and save that cite what was new", () => {
    const env = setup();
    const { a, b } = env.base();
    const other = env.finalize(["src/a.ts"], at(2));
    env.save({ reviewToken: env.read().reviewToken, sections: [section("A", [a, other]), section("B", [b])] });

    env.finalize(["src/a.ts"], undefined, { maintainedKnowledgePages: [SLUG] });

    expect(env.state()).toBe("fresh/0");
  });
});

describe("a write that marks nothing", () => {
  /** `count` unrelated late Sessions, passed, then made related by a file the cited Session gained. */
  const returned = (count: number) => {
    const env = setup();
    const { a } = env.base();
    const late = Array.from({ length: count }, (_, index) => env.finalize(["src/l.ts"], at(0, index % 60)));
    env.mark(env.read().reviewToken);
    expect(env.state()).toBe("fresh/0");
    env.setFiles(a, ["src/a.ts", "src/l.ts"]);
    const waiting = (context = env.read()) =>
      context.sessions.filter(({ reasons }) => reasons?.includes("late")).map(({ id }) => id);
    return { env, a, late, waiting };
  };

  it("keeps a returned Session listed until a mark", () => {
    const { env, a, late, waiting } = returned(1);
    const context = env.read();
    expect(waiting(context)).toEqual(late);

    const saved = env.save({ reviewToken: context.reviewToken, upsertSections: [section("A", [a], "Other.")] });

    expect(waiting()).toEqual(late);
    env.mark(saved.reviewToken!);
    expect(waiting()).toEqual(late);
    env.mark(env.read().reviewToken);
    expect(env.state()).toBe("fresh/0");
  });

  it("does not give a source back that its writer dropped", () => {
    const { env, a, late, waiting } = returned(1);

    env.save({ reviewToken: env.read().reviewToken, upsertSections: [section("B", [a])] });

    expect(waiting()).toEqual(late);
  });

  it("keeps the returned Sessions of a read that left some out", () => {
    const { env, a, late, waiting } = returned(70);
    const context = env.read();
    expect(waiting(context)).toHaveLength(60);

    env.save({ reviewToken: context.reviewToken, upsertSections: [section("A", [a], "Other.")] });

    expect(env.state()).toBe("has_new_data/70");
    expect(new Set(env.drain())).toEqual(new Set(late));
    expect(env.state()).toBe("fresh/0");
  });
});

describe("a requested page with more new Sessions than one read lists", () => {
  const requested = () => {
    const env = setup();
    const { a } = env.base();
    const added = Array.from({ length: 70 }, (_, index) => env.finalize(["src/a.ts"], at(13, index % 60)));
    env.request();
    const context = env.read();
    expect([context.sessions.length, context.truncated]).toEqual([60, true]);
    return { env, a, added, context, newest: context.sessions[0]!.id };
  };

  it.each(["mark", "section update"])("refuses a cursor past what the read accounts for: %s", (how) => {
    const { env, a, context, newest } = requested();
    env.tick();
    const page = { projectRoot: env.projectRoot, slug: SLUG, reviewToken: context.reviewToken };

    const result =
      how === "mark"
        ? env.store.markKnowledgePageChecked({ ...page, throughSessionId: newest })
        : env.store.saveKnowledgePage({
            ...page,
            idempotencyKey: "past",
            upsertSections: [section("A", [a], "Other.")],
            checkedThroughSessionId: newest,
          });

    expect(result).toMatchObject({ outcome: "invalid_cursor", fix: expect.stringContaining("read again") });
    expect(env.pageOf()).toMatchObject({ version: 1, newSessionCount: 70 });
  });

  it("is read to the end by the refusal's own advice", () => {
    const { env, a, added, context } = requested();
    env.save({ reviewToken: context.reviewToken, sections: [section("A", [a], "Whole page.")] });
    expect(env.state()).toBe("has_new_data/70");

    const given = env.drain();

    for (const id of added) expect(given).toContain(id);
    expect(env.state()).toBe("fresh/0");
  });
});
