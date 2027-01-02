// Nobody judged a Session by a page whose sections nobody can read: whatever would move the page past one, or answer a
// request, leaves both as they are (R2). Only a whole save moves it, since it replaces what could not be read.
import { beforeEach, describe, expect, it } from "vitest";
import { PROJECTIONS } from "../../packages/storage/src/index.js";
import { rebuildProjectionOn } from "../../packages/storage/src/projector/maintenance.js";
import { buildProjections } from "../helpers/build-projections.js";
import { IMPORT_PATHS } from "../helpers/import-paths.js";
import { holdClock, PageComputer, SLUG, tick } from "../helpers/page-request-world.js";

const DAMAGED = '[{"heading":"Rules"';
const PROGRESS = `SELECT covered_through_completed_at, covered_through_session_id, checked_through_session_id,
  reviewed_through_revision, review_basis_json FROM knowledge_pages`;

let a: PageComputer;
let good: string;

const progress = () => a.store.databaseHandle.prepare(PROGRESS).get();
const write = (text: string) =>
  a.store.databaseHandle.prepare("UPDATE knowledge_pages SET sections_json = ?").run(text);

function finish(key: string, maintained?: string[], computer = a) {
  tick();
  const saved = computer.store.finalizeSession({
    projectRoot: computer.root,
    idempotencyKey: key,
    title: "Thin the plums",
    summary: "Fictional summary.",
    changedFiles: [],
    completedAt: new Date(Date.now()).toISOString(),
    verification: { status: "not_run" },
    ...(maintained ? { maintainedKnowledgePages: maintained } : {}),
  });
  if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  return saved;
}

/** The Sessions a read lists as new. */
const listed = (computer = a): string[] => {
  const read = computer.read();
  if (!("sessions" in read)) throw new Error("Expected a whole read.");
  return read.sessions.map(({ id }) => id).filter((id) => id !== computer.source);
};

beforeEach(() => {
  holdClock();
  a = PageComputer.withProject().writePage();
  good = (a.store.databaseHandle.prepare("SELECT sections_json AS text FROM knowledge_pages").get() as { text: string })
    .text;
});

const unreadable = { outcome: "stored_value_unreadable", field: "sections" };
/** What would move the page: the credential its caller holds, the write, and what it answers. */
const ENTRANCES: Record<
  string,
  { take: () => unknown; write: (held: never, session: string) => unknown; says: object }
> = {
  "marked checked through a Session": {
    take: () => a.read().reviewToken,
    write: (reviewToken: string, throughSessionId) =>
      a.store.markKnowledgePageChecked({ projectRoot: a.root, slug: SLUG, reviewToken, throughSessionId }),
    says: unreadable,
  },
  "marked checked": {
    take: () => a.read().reviewToken,
    write: (reviewToken: string) => a.check(reviewToken),
    says: unreadable,
  },
  "one section updated": {
    take: () => a.read().reviewToken,
    write: (reviewToken: string, checkedThroughSessionId) =>
      a.store.saveKnowledgePage({
        projectRoot: a.root,
        slug: SLUG,
        idempotencyKey: "one-section",
        reviewToken,
        checkedThroughSessionId,
        upsertSections: a.sections("More"),
      }),
    says: unreadable,
  },
  "a request answered as checked on the Web": {
    take: () => a.page(),
    write: (page: ReturnType<PageComputer["page"]>) => a.webAnswer(page, "checked"),
    says: unreadable,
  },
  "every projection built again": {
    take: () => undefined,
    write: () => {
      for (const projection of PROJECTIONS) rebuildProjectionOn(a.store.databaseHandle, projection);
      return a.page();
    },
    says: { unreadable: ["sections"], needsReview: true },
  },
};

describe("a page whose sections nobody can read", () => {
  describe.each(Object.entries(ENTRANCES))("%s", (_name, { take, write: send, says }) => {
    it.each(["before", "after"])("moves nothing with what its caller read %s the damage", (when) => {
      a.request();
      const { id } = finish("work").session;
      const early = take();
      write(DAMAGED);
      const was = progress();
      const held = when === "before" ? early : take();

      expect(send(held as never, id)).toMatchObject(says);
      expect(progress()).toEqual(was);
      expect(a.pending()).toHaveLength(1);

      write(good);
      expect(listed()).toEqual([id]);
    });
  });

  it("is named by the finalize that maintained it, as long as nobody can read it", () => {
    write(DAMAGED);
    const was = progress();
    const warning = { id: SLUG, list: "maintainedKnowledgePages", code: "sections_unreadable" };
    const saved = finish("work", [SLUG]);

    expect(saved.referenceWarnings).toEqual([warning]);
    expect(saved).not.toHaveProperty("knowledgePagesAcknowledged");
    expect(progress()).toEqual(was);

    const at = Date.parse(saved.session.completedAt);
    const again = () => {
      holdClock();
      tick(at - Date.now() - 1000);
      return finish("work", [SLUG]);
    };
    expect(again()).toMatchObject({ duplicate: true, referenceWarnings: [warning] });
    write(good);
    expect(again()).not.toHaveProperty("referenceWarnings");
    expect(listed()).toEqual([saved.session.id]);
  });

  it("is confirmed by the finalize that maintained it where its sections can be read", () => {
    const saved = finish("work", [SLUG]);
    expect(saved.knowledgePagesAcknowledged).toEqual([SLUG]);
    expect(listed()).toEqual([]);
  });

  it("does not take a place from a save sent again", () => {
    const { id } = finish("work").session;
    const sent = {
      projectRoot: a.root,
      slug: SLUG,
      idempotencyKey: "twice",
      reviewToken: a.read().reviewToken,
      upsertSections: a.sections("More"),
    };
    expect(a.store.saveKnowledgePage(sent)).toMatchObject({ outcome: "knowledge_page_saved" });
    good = (
      a.store.databaseHandle.prepare("SELECT sections_json AS text FROM knowledge_pages").get() as { text: string }
    ).text;
    write(DAMAGED);
    const was = progress();
    expect(a.store.saveKnowledgePage({ ...sent, checkedThroughSessionId: id })).toMatchObject({
      duplicate: true,
      page: { unreadable: ["sections"] },
    });
    expect(progress()).toEqual(was);
    write(good);
    expect(listed()).toEqual([id]);
  });

  it.each([
    ["what the key saved", "version = 2", "upsertSections"],
    ["what the key saved", "version = 2", "sections"],
    ["the version the key updated", "version = 1", "upsertSections"],
  ] as const)("does not call a save sent again another one where %s cannot be read (%s, %s)", (_what, which, by) => {
    const sent = {
      projectRoot: a.root,
      slug: SLUG,
      idempotencyKey: "twice",
      reviewToken: a.read().reviewToken,
      [by]: a.sections("More"),
    };
    expect(a.store.saveKnowledgePage(sent)).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(a.store.saveKnowledgePage(sent)).toMatchObject({ duplicate: true });
    a.store.databaseHandle.prepare(`UPDATE knowledge_page_versions SET sections_json = ? WHERE ${which}`).run(DAMAGED);
    expect(a.store.saveKnowledgePage(sent)).toMatchObject({ outcome: "idempotency_conflict", cause: "unconfirmed" });
  });

  it.each(IMPORT_PATHS)("takes no place of a file whose page says the same version (%s)", (path) => {
    const { id } = finish("work").session;
    const b = a.twin();
    const read = b.read();
    b.store.markKnowledgePageChecked({
      projectRoot: b.root,
      slug: SLUG,
      reviewToken: read.reviewToken,
      throughSessionId: id,
    });
    expect(listed(b)).toEqual([]);
    write(DAMAGED);
    // The file's page is unreadable too, so the import has no text to fill in.
    b.store.databaseHandle.prepare("UPDATE knowledge_pages SET sections_json = ?").run(DAMAGED);
    const was = progress();
    a.take(b.file(), "newer-wins", path);
    expect(progress()).toEqual(was);
    write(good);
    expect(listed()).toEqual([id]);
  });

  it.each(["an Agent", "the user"])("moves with the whole page %s saves in its place", (who) => {
    a.request();
    const { id } = finish("work").session;
    write(DAMAGED);
    const saved =
      who === "the user"
        ? a.webSave(a.page())
        : a.store.saveKnowledgePage({
            projectRoot: a.root,
            slug: SLUG,
            idempotencyKey: "whole",
            reviewToken: a.read().reviewToken,
            checkedThroughSessionId: id,
            sections: a.sections(),
          });
    expect(saved.outcome).toMatch(/saved|updated/u);
    expect(a.page()).not.toHaveProperty("unreadable");
    expect(a.pending()).toEqual([]);
    expect(listed()).toEqual([]);
  });

  it.each(["knowledge_pages", "knowledge_page_versions"])(
    "says that it was saved since without naming headings nobody can tell apart (%s)",
    (table) => {
      const { reviewToken } = a.read();
      const save = (key: string, token: string) =>
        a.store.saveKnowledgePage({
          projectRoot: a.root,
          slug: SLUG,
          idempotencyKey: key,
          reviewToken: token,
          upsertSections: [{ heading: "More", content: `As ${key} says.`, sourceSessionIds: [a.source] }],
        });
      expect(save("one", reviewToken)).toMatchObject({ outcome: "knowledge_page_saved" });
      const conflict = { outcome: "version_conflict", baseVersion: 1, currentVersion: 2 };
      expect(save("two", reviewToken)).toEqual({
        ...conflict,
        reason: expect.any(String),
        changedHeadings: ["More"],
      });
      a.store.databaseHandle
        .prepare(`UPDATE ${table} SET sections_json = ?${table === "knowledge_pages" ? "" : " WHERE version = 1"}`)
        .run(DAMAGED);
      expect(save("two", reviewToken)).toEqual({ ...conflict, reason: expect.any(String) });
    },
  );

  it.each([false, true])(
    "asks for each source to be checked where a file takes the place of a page that asked it (unreadable: %s)",
    (isDamaged) => {
      const b = a.twin();
      tick();
      b.store.updateSessionMetadata({ sessionId: b.source, changedFiles: ["docs/pear.md"], changedFilesMode: "merge" });
      tick();
      b.save(b.read().reviewToken);
      // The page comes first, and the change its writer knew of only later: until somebody looks, it may not be known.
      const early = b.file();
      for (const rows of Object.values(early.tables))
        if (rows.some((row) => "session_id" in row)) rows.splice(0, Infinity);
      early.tables.sessions.splice(0, Infinity);
      a.take(early);
      tick();
      a.take(b.file());
      expect([a.page(), b.page()].map(({ version, needsReview = false }) => [version, needsReview])).toEqual([
        [2, true],
        [2, false],
      ]);
      tick();
      const upsertSections = [{ heading: "More", content: "Water it.", sourceSessionIds: [b.source] }];
      const update = { projectRoot: b.root, slug: SLUG, idempotencyKey: "more", upsertSections };
      b.store.saveKnowledgePage({ ...update, reviewToken: b.read().reviewToken });
      if (isDamaged) write(DAMAGED);
      a.take(b.file());
      expect(a.page()).toMatchObject({ version: 3, needsReview: true });
    },
  );

  it("lets the user withdraw a request, which says nothing of the page", () => {
    a.request();
    write(DAMAGED);
    const was = progress();
    expect(a.webAnswer(a.page(), "cancelled")).toMatchObject({ answered: 1 });
    expect(progress()).toEqual(was);
  });
});

describe("a page with a source whose changed files nobody can read", () => {
  const SHARED = "src/gate.ts";
  const add = (key: string, file: string, minutes = 0, computer = a): string => {
    tick();
    const saved = computer.store.finalizeSession({
      projectRoot: computer.root,
      idempotencyKey: key,
      title: key,
      summary: "Fictional summary.",
      changedFiles: [file],
      completedAt: new Date(Date.now() - minutes * 60_000).toISOString(),
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  };

  it.each([true, false])(
    "lists late work that may share one of them (listed by the page's own state: %s)",
    (isBuilt) => {
      const [told, lost] = [add("told", "docs/pear.md"), add("lost", SHARED)];
      a.request();
      a.save(a.read().reviewToken, undefined, [{ heading: "All", content: "Shut.", sourceSessionIds: [told, lost] }]);
      const [late, other] = [add("late", SHARED, 30), add("other", "docs/plum.md", 40)];
      const setFiles = (text: string) =>
        a.store.databaseHandle.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?").run(text, lost);
      const list = () => {
        if (isBuilt) buildProjections(a.store);
        const { newSessionCount } = a.page();
        const ids = listed().filter((id) => id === late || id === other);
        return { newSessionCount, ids: ids.sort() };
      };
      expect(list()).toEqual({ newSessionCount: 1, ids: [late] });
      setFiles("[");
      expect(list()).toEqual({ newSessionCount: 2, ids: [late, other].sort() });
      setFiles(JSON.stringify([SHARED]));
      expect(list()).toEqual({ newSessionCount: 1, ids: [late] });
      setFiles("[");
      a.check(a.read().reviewToken);
      expect(list()).toEqual({ newSessionCount: 0, ids: [] });
      setFiles(JSON.stringify([SHARED]));
      expect(list()).toEqual({ newSessionCount: 0, ids: [] });
    },
  );

  it.each([false, true])(
    "gives back a source that changed here once an edit drops it, also where a file moved the page (unreadable: %s)",
    (isDamaged) => {
      const [changed, lost] = [add("changed", SHARED), add("lost", "docs/pear.md")];
      const sections = [{ heading: "All", content: "Shut.", sourceSessionIds: [changed, lost, a.source] }];
      a.request();
      a.save(a.read().reviewToken, undefined, sections);
      const setFiles = a.store.databaseHandle.prepare("UPDATE sessions SET changed_files_json = ? WHERE id = ?");
      if (isDamaged) setFiles.run("[", lost);
      const b = a.twin();
      tick();
      a.store.updateSessionMetadata({ sessionId: changed, changedFiles: ["docs/pear.md"], changedFilesMode: "merge" });
      const more = add("more", SHARED, 0, b);
      const { reviewToken } = b.read();
      b.store.markKnowledgePageChecked({ projectRoot: b.root, slug: SLUG, reviewToken, throughSessionId: more });
      const reasons = () => {
        const read = a.read();
        return "sessions" in read && read.sessions.find(({ id }) => id === changed)?.reasons;
      };
      const { covered_through_session_id: was } = progress() as { covered_through_session_id: string };
      expect([was, reasons()]).toEqual([lost, ["source_changed"]]);
      tick();
      a.take(b.file());
      expect(progress()).toMatchObject({ covered_through_session_id: more });
      if (isDamaged) setFiles.run('["docs/pear.md"]', lost);
      a.webSave(a.page(), [{ heading: "All", content: "Shut.", sourceSessionIds: [lost, a.source] }]);
      expect(reasons()).toEqual(["late"]);
    },
  );
});
