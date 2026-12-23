import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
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
  };
}

type Env = ReturnType<typeof setup>;
const many = (env: Env, count: number, files: string[], hour: number) =>
  Array.from({ length: count }, (_, index) => env.finalize(files, at(hour, index)));

describe("the basis a Knowledge page's progress is judged against", () => {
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

  it("a Web edit while Sessions are returned moves neither the basis nor the revision", () => {
    const env = setup();
    const { a, b } = env.base();
    const x = env.finalize(["src/z.ts"], at(1));
    env.mark(env.read().reviewToken);
    env.setFiles(b, ["src/b.ts", "src/z.ts"]);
    const before = env.stored();

    env.tick();
    env.store.updateKnowledgePage({ pageId: env.pageOf().id, sections: [section("A", [a]), section("B", [b])] });

    expect(env.stored()).toEqual({ ...before, c: expect.any(String) });
    expect(env.listed()).toContain(x);
  });

  it("a section update without a cursor rewrites the basis only", () => {
    const env = setup();
    env.base();
    const y = env.finalize(["src/y.ts"], at(13));
    const before = env.stored();

    env.save({ reviewToken: env.read().reviewToken, upsertSections: [section("Y", [y])] });

    const after = env.stored();
    expect({ c: after.c, r: after.r }).toEqual({ c: before.c, r: before.r });
    expect((JSON.parse(after.w!) as { files: string[] }).files).toContain("src/y.ts");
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
