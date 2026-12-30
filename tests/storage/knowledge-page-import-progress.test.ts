import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageContext, KnowledgePageSection, ProjectDataExport } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importChoosing } from "../helpers/import-choices.js";

const SLUG = "architecture";
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const section = (heading: string, sourceSessionIds: string[], content = `${heading} rule.`): KnowledgePageSection => ({
  heading,
  content,
  sourceSessionIds,
});
const at = (hour: number, minute = 0) => new Date(Date.UTC(2030, 0, 1, hour, minute)).toISOString();

/** Machines of one person: the same folder, one database each, one clock. */
function setup() {
  const root = mkdtempSync(join(tmpdir(), "wi-import-progress-"));
  tempDirs.push(root);
  mkdirSync(join(root, "apiary"));
  const projectRoot = canonicalizeProjectRoot(join(root, "apiary"));
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse(at(12)));
  const tick = () => vi.advanceTimersByTime(1000);
  let counter = 0;

  function machine(from?: ProjectDataExport) {
    const store = new WorkIntelligenceStore(join(root, `${(counter += 1)}.db`));
    stores.push(store);
    const db = (store as unknown as { db: DatabaseSync }).db;
    if (from) {
      store.importProjectData({ bundle: from });
    } else {
      store.addProject("Apiary", projectRoot);
    }
    const projectId = (db.prepare("SELECT id FROM projects").get() as { id: string }).id;
    store.updateProject(projectId, { status: "tracked" });
    const finalize = (files: string[] | undefined, completedAt: string) => {
      tick();
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: `session-${(counter += 1)}`,
        title: `Session ${counter}`,
        summary: "Synthetic.",
        ...(files ? { changedFiles: files } : {}),
        completedAt,
        verification: { status: "passed" },
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
      tick();
      return result.session.id;
    };
    const read = (slug = SLUG) => {
      tick();
      const result = store.getKnowledgePageContext({ projectRoot, slug });
      if (result.outcome !== "knowledge_page_context") throw new Error(result.outcome);
      return result as KnowledgePageContext;
    };
    const mark = (context = read(), slug = SLUG) => {
      tick();
      const through = context.sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1)?.id;
      store.markKnowledgePageChecked({
        projectRoot,
        slug,
        reviewToken: context.reviewToken,
        ...(through ? { throughSessionId: through } : {}),
      });
    };
    const drain = (slug = SLUG) => {
      const given = new Set<string>();
      for (let round = 0; round < 20; round += 1) {
        const context = read(slug);
        const waiting = context.sessions.filter(({ reasons }) => reasons?.some((r) => r === "new" || r === "late"));
        if (waiting.length === 0) break;
        for (const { id } of waiting) given.add(id);
        mark(context, slug);
      }
      return given;
    };
    const save = (input: Record<string, unknown>, slug = SLUG) => {
      tick();
      const result = store.saveKnowledgePage({
        projectRoot,
        slug,
        idempotencyKey: `save-${(counter += 1)}`,
        ...input,
      });
      if (result.outcome !== "knowledge_page_saved") throw new Error(result.outcome);
    };
    const create = (sections: KnowledgePageSection[], slug = SLUG) => {
      store.requestKnowledgePageUpdate({ projectRoot, slug, title: slug, question: `What is ${slug}?` });
      save({ reviewToken: read(slug).reviewToken, sections }, slug);
      mark(read(slug), slug);
    };
    const state = () => {
      const found = store.listKnowledgePages({ projectRoot });
      if (found.outcome !== "knowledge_pages") throw new Error(found.outcome);
      const page = found.items.find((item) => item.slug === SLUG)!;
      return `${page.status}/${page.newSessionCount}`;
    };
    const dump = () => {
      tick();
      return JSON.parse(JSON.stringify(store.exportProjectData({ projectIds: [projectId] }))) as ProjectDataExport;
    };
    const load = (bundle: ProjectDataExport, strategy: "merge" | "newer-wins" = "newer-wins") => {
      tick();
      const result = importChoosing(store, { bundle, strategy });
      if (result.outcome !== "project_data_imported") throw new Error(result.outcome);
      return result;
    };
    const row = (slug = SLUG) =>
      db
        .prepare(
          `SELECT version, covered_through_completed_at AS c, covered_through_session_id AS i,
             checked_through_session_id AS k, reviewed_through_revision AS r, review_basis_json AS w,
             sections_json AS s FROM knowledge_pages WHERE slug = ?`,
        )
        .get(slug) as {
        version: number;
        c: string;
        i: string | null;
        k: string | null;
        r: number;
        w: string | null;
        s: string;
      };
    const setFiles = (sessionId: string, changedFiles: string[]) => {
      tick();
      store.updateSessionMetadata({ sessionId, changedFiles, changedFilesMode: "replace" });
    };
    const link = (sessionId: string, relatedSessionId: string, linked = true) => {
      tick();
      store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked }, "agent");
    };
    const remove = (sessionId: string) => {
      tick();
      store.setSessionVoid({ sessionId, voided: true, reason: "Fixture." });
      store.deleteSession(sessionId);
    };
    const revision = () => (db.prepare("SELECT data_revision AS r FROM change_revisions").get() as { r: number }).r;
    return {
      store,
      db,
      finalize,
      read,
      mark,
      drain,
      save,
      create,
      state,
      dump,
      load,
      row,
      setFiles,
      link,
      remove,
      revision,
    };
  }

  /** A machine with a page of two sections, A citing a Session of src/a.ts and B one of src/b.ts. */
  const written = (bFiles: string[] | undefined = ["src/b.ts"]) => {
    const left = machine();
    const a = left.finalize(["src/a.ts"], at(10));
    const b = left.finalize(bFiles, at(10, 1));
    left.create([section("A", [a]), section("B", [b])]);
    return { left, a, b };
  };
  return { machine, written, tick, projectRoot };
}

/** Importing the same file again writes nothing. */
function again(target: ReturnType<ReturnType<typeof setup>["machine"]>, bundle: ProjectDataExport) {
  const before = [target.row(), target.revision()];
  target.load(bundle);
  expect([target.row(), target.revision()]).toEqual(before);
}

describe("a Knowledge page's progress through a file", () => {
  it("two machines: a Session recorded before the start is not swallowed by a round trip", () => {
    const env = setup();
    const { left, b } = env.written();
    const right = env.machine(left.dump());
    const x = right.finalize(["src/z.ts"], at(1));
    right.drain();
    right.mark();
    left.setFiles(b, ["src/b.ts", "src/z.ts"]);

    const file = right.dump();
    left.load(file);
    expect(left.state()).toBe("has_new_data/1");
    again(left, file);
    right.load(left.dump());
    left.load(right.dump());

    expect(left.drain()).toContain(x);
    right.drain();
    expect([left.state(), right.state()]).toEqual(["fresh/0", "fresh/0"]);
  });

  it("a same-content import does not advance while local Sessions are returned", () => {
    const env = setup();
    const { left, b } = env.written();
    const x = left.finalize(["src/z.ts"], at(1));
    left.mark();
    const right = env.machine(left.dump());
    right.finalize(["src/a.ts"], at(13));
    right.drain();
    left.setFiles(b, ["src/b.ts", "src/z.ts"]);

    left.load(right.dump());

    expect(left.drain()).toContain(x);
  });

  it("an adopted page takes the basis of its new content", () => {
    const env = setup();
    const { left, a } = env.written();
    const right = env.machine(left.dump());
    const other = right.finalize(["src/d.ts"], at(13));
    right.drain();
    right.save({ reviewToken: right.read().reviewToken, sections: [section("A", [a]), section("B", [other])] });
    const x = right.finalize(["src/b.ts"], at(1));
    right.mark();

    left.load(right.dump());
    expect(JSON.parse(left.row().w!)).toMatchObject({ files: ["src/a.ts", "src/d.ts"] });
    expect(JSON.parse(left.row().w!)).not.toHaveProperty("h");
    left.setFiles(other, ["src/d.ts", "src/b.ts"]);

    expect(left.drain()).toContain(x);
  });

  it.each([
    ["deleting a cited Session does not hide a pending one", "delete", "has_new_data/1"],
    ["voiding a cited Session is not a deletion", "void", "has_new_data/1"],
    ["changing a citation returns what it makes related", "cite", "has_new_data"],
  ])("the peer %s", (_, what, expected) => {
    const env = setup();
    const { left, a, b } = env.written();
    const x = left.finalize(["src/z.ts"], at(9));
    left.mark();
    const right = env.machine(left.dump());
    right.mark();
    if (what !== "cite") left.setFiles(b, ["src/b.ts", "src/z.ts"]);
    if (what === "cite") {
      const other = right.finalize(["src/z.ts"], at(13));
      right.drain();
      right.save({ reviewToken: right.read().reviewToken, sections: [section("A", [a]), section("B", [other])] });
    } else {
      env.tick();
      right.store.setSessionVoid({ sessionId: b, voided: true, reason: "Fixture." });
      if (what === "delete") right.store.deleteSession(b);
    }

    left.load(right.dump());

    if (expected === "fresh/0") {
      expect(left.state()).toBe("fresh/0");
    } else {
      expect(left.state()).not.toBe("fresh/0");
      expect(left.drain()).toContain(x);
    }
  });

  it.each([
    ["a source only one side gave files", "files"],
    ["a link only one side has", "link"],
  ])("%s keeps the Session pending when the content is adopted", (_, what) => {
    const env = setup();
    const { left, a, b } = env.written();
    const x = left.finalize(["src/z.ts"], at(9));
    left.mark();
    const right = env.machine(left.dump());
    right.save({
      reviewToken: right.read().reviewToken,
      sections: [section("A", [a], "Rewritten."), section("B", [b])],
    });
    env.tick();
    if (what === "files") left.setFiles(b, ["src/b.ts", "src/z.ts"]);
    else {
      // The link alone: linking also stamps both Session rows, which would leave x out of the file's vouching anyway.
      const stamps = left.db.prepare("SELECT id, updated_at FROM sessions").all() as Array<Record<string, string>>;
      left.store.linkSessions({ sessionId: x, relatedSessionId: a, relation: "related", linked: true }, "agent");
      const restore = left.db.prepare("UPDATE sessions SET updated_at = ? WHERE id = ?");
      for (const stamp of stamps) restore.run(stamp.updated_at!, stamp.id!);
    }

    const file = right.dump();
    left.load(file);

    // x is older than both cited Sessions, so the position stops before it and they are after the position again.
    expect(left.state()).toBe("has_new_data/3");
    again(left, file);
    expect(left.drain()).toContain(x);
  });

  it("takes the progress of the version that stays current where both sides saved one text at one moment", () => {
    const env = setup();
    const { left, a, b } = env.written();
    const right = env.machine(left.dump());
    const reviewed = right.finalize(["src/a.ts"], at(13));
    right.drain();
    for (const side of [left, right]) {
      vi.setSystemTime(Date.parse(at(14)));
      side.save({ reviewToken: side.read().reviewToken, sections: [section("A", [a]), section("B", [b])] });
    }
    expect(left.row()).toMatchObject({ version: right.row().version, s: right.row().s });
    expect([left.row().i, right.row().i]).toEqual([b, reviewed]);
    // Of two versions made at one moment the larger ID is the later.
    const file = right.dump();
    const theirs = file.tables.knowledge_page_versions!.find(({ version }) => version === right.row().version)!;
    theirs.id = "ffffffff-ffff-4fff-bfff-ffffffffffff";

    left.load(file);
    expect(left.row()).toMatchObject({ s: right.row().s, i: reviewed });
  });

  it("the export stops before the first pending Session, returned ones included", () => {
    const env = setup();
    const { left, a, b } = env.written();
    const earlier = left.finalize(["src/q.ts"], at(0));
    const x = left.finalize(["src/z.ts"], at(9));
    left.mark();
    left.setFiles(b, ["src/b.ts", "src/z.ts"]);
    const stored = left.row();

    const page = left.dump().tables.knowledge_pages[0]!;

    expect(page.covered_through_session_id).toBe(earlier);
    expect(page.checked_through_session_id).toBeNull();
    expect(left.row()).toEqual(stored);
    expect([a, x]).not.toContain(page.covered_through_session_id);
  });

  it.each([
    ["full", ["src/b.ts"], { knowledgePagesConfirmedUnrelated: 1 }],
    ["partial", undefined, { knowledgePagesPartialEvidence: 1 }],
  ])("the two import counts follow the page's evidence (%s)", (kind, bFiles, expected) => {
    const env = setup();
    const { left, a, b } = env.written(bFiles);
    const right = env.machine(left.dump());
    const unknown = kind === "partial" ? right.finalize(undefined, at(13)) : undefined;
    const added = right.finalize(["src/a.ts"], at(13, 1));
    right.drain();
    right.save({
      reviewToken: right.read().reviewToken,
      sections: [section("A", [a, added, ...(unknown ? [unknown] : [])]), section("B", [b])],
    });
    left.finalize(["src/y.ts"], at(1));

    const result = left.load(right.dump());

    expect(result).toMatchObject(expected);
  });

  it("a page new to this machine passes what the file vouches for and what cannot be a candidate", () => {
    const env = setup();
    const source = env.machine();
    const a = source.finalize(["src/a.ts"], at(10));
    const right = env.machine(source.dump());
    source.create([section("A", [a])]);
    const x = right.finalize(["src/a.ts"], at(1));
    right.finalize(["src/z.ts"], at(2));

    const file = source.dump();
    const result = right.load(file, "merge");

    expect(result).not.toHaveProperty("knowledgePagesConfirmedUnrelated");
    expect(right.row().c).toBe("");
    expect(right.drain()).toContain(x);
    expect(right.row().r).toBeGreaterThan(0);
  });

  it("leaves an existing page as it is under merge", () => {
    const env = setup();
    const { left } = env.written();
    const right = env.machine(left.dump());
    right.finalize(["src/a.ts"], at(13));
    right.drain();
    const before = left.row();

    left.load(right.dump(), "merge");

    expect(left.row()).toEqual(before);
    expect(left.state()).toBe("has_new_data/1");
  });

  it("moves the position along the Sessions the other machine listed, and writes nothing the second time", () => {
    const env = setup();
    const { left } = env.written();
    const right = env.machine(left.dump());
    const y = right.finalize(["src/a.ts"], at(13));
    right.drain();

    const file = right.dump();
    left.load(file);

    expect(left.row().i).toBe(y);
    expect(left.state()).toBe("fresh/0");
    again(left, file);
  });

  // The other computer passed the Session as unrelated under a citation this one has lost, so it listed it to nobody.
  it.each(["the project's own ID", "an ID of its own for the project"])(
    "a cited Session deleted here still says what the other machine listed, with %s",
    (id) => {
      const env = setup();
      const { left: right, a } = env.written();
      const left = id === "the project's own ID" ? env.machine(right.dump()) : env.machine();
      left.load(right.dump());
      left.remove(a);
      const y = right.finalize(["src/z.ts"], at(13));
      right.drain();
      const before = left.row();

      const file = right.dump();
      left.load(file);

      expect(left.row().i).toBe(before.i);
      expect(left.drain()).toContain(y);
      again(left, file);
    },
  );

  it("takes what the other machine listed for a link to a Session deleted here", () => {
    const env = setup();
    const { left: right, a } = env.written();
    const left = env.machine(right.dump());
    left.remove(a);
    const y = right.finalize(["src/z.ts"], at(13));
    right.link(y, a);
    expect(right.drain()).toContain(y);

    const file = right.dump();
    left.load(file);

    expect(left.row().i).toBe(y);
    again(left, file);
  });

  it("moves past a Session the file gives new files, which is received again and so is not a returned one", () => {
    const env = setup();
    const { left } = env.written();
    const x = left.finalize(["src/z.ts"], at(9));
    left.mark();
    const right = env.machine(left.dump());
    right.setFiles(x, ["src/a.ts"]);
    right.finalize(["src/a.ts"], at(13));
    right.drain();

    left.load(right.dump());

    expect(left.state()).toBe("fresh/0");
  });

  it("counts a Session the file moves as received again, not as returned, when a source also gains files", () => {
    const env = setup();
    const { left, b } = env.written();
    const x = left.finalize(["src/z.ts"], at(9));
    left.mark();
    const right = env.machine(left.dump());
    right.setFiles(b, ["src/b.ts", "src/z.ts"]);
    right.setFiles(x, ["src/z.ts", "src/y.ts"]);
    const y = right.finalize(["src/a.ts"], at(13));
    right.drain();

    left.load(right.dump());

    expect(left.row().i).toBe(y);
  });

  it.each([true, false])("a position the import moves is labelled as the file labels it (labelled: %s)", (labelled) => {
    const env = setup();
    const { left, a, b } = env.written();
    const file = left.dump();
    file.tables.knowledge_pages[0]!.checked_through_session_id = labelled ? b : null;
    left.db
      .prepare(
        `UPDATE knowledge_pages SET covered_through_session_id = s.id, checked_through_session_id = s.id,
           covered_through_completed_at = s.completed_at FROM sessions s WHERE s.id = ?`,
      )
      .run(a);
    left.load(file);

    expect(left.row()).toMatchObject({ i: b, k: labelled ? b : null });
    again(left, file);
  });

  it.each([
    ["the file's label when it names the position", false, true],
    ["no label that names another Session", true, false],
  ])("an unlabelled position takes %s, under newer-wins only", (_, elsewhere, taken) => {
    const env = setup();
    const { left, a, b } = env.written();
    const right = env.machine(left.dump());
    left.db.prepare("UPDATE knowledge_pages SET checked_through_session_id = NULL").run();
    const file = right.dump();
    file.tables.knowledge_pages[0]!.checked_through_session_id = elsewhere ? a : b;
    const stored = left.row();
    expect(stored.i).toBe(b);

    left.load(file, "merge");
    expect(left.row()).toEqual(stored);
    const preview = left.store.previewProjectDataImport({ bundle: file, strategy: "newer-wins" });
    left.load(file);

    expect(preview.updates.knowledge_pages ?? 0).toBe(taken ? 1 : 0);
    expect(left.row()).toEqual({ ...stored, k: taken ? b : null });
    again(left, file);
  });

  it("reads a project's Sessions as often for twenty pages as for two", () => {
    const statements = (pageCount: number) => {
      const env = setup();
      const { left, a } = env.written();
      const slugs = Array.from({ length: pageCount - 1 }, (_, index) => `topic-${index}`);
      for (const slug of slugs) left.create([section("A", [a])], slug);
      const right = env.machine(left.dump());
      right.finalize(["src/a.ts"], at(13));
      right.drain();
      for (const slug of slugs) right.drain(slug);
      const file = right.dump();
      let count = 0;
      const real = left.db.prepare.bind(left.db);
      vi.spyOn(left.db, "prepare").mockImplementation((sql: string) => {
        const statement = real(sql);
        if (!/\b(FROM|JOIN) sessions\b/.test(sql)) return statement;
        for (const method of ["all", "get"] as const) {
          const run = statement[method].bind(statement) as (...values: unknown[]) => unknown;
          Object.assign(statement, {
            [method]: (...values: unknown[]) => {
              count += 1;
              return run(...values);
            },
          });
        }
        return statement;
      });
      left.load(file);
      vi.restoreAllMocks();
      for (const slug of slugs) expect(left.row(slug).i).not.toBe(a);
      return count;
    };

    expect(statements(20)).toBe(statements(2));
  });

  it("does not move the same content's position from a file of an earlier schema", () => {
    const env = setup();
    const { left } = env.written();
    const right = env.machine(left.dump());
    right.finalize(["src/a.ts"], at(13));
    right.drain();
    const before = left.row();

    left.load({ ...right.dump(), schemaVersion: 71 });

    expect(left.row().i).toBe(before.i);
    expect(left.state()).toBe("has_new_data/1");
  });

  it("keeps the content when a file's page was never written, however late its update was asked for", () => {
    const env = setup();
    const left = env.machine();
    const a = left.finalize(["src/a.ts"], at(10));
    left.store.requestKnowledgePageUpdate({ projectRoot: env.projectRoot, slug: SLUG });
    const right = env.machine(left.dump());
    left.save({ reviewToken: left.read().reviewToken, sections: [section("A", [a])] });
    const before = left.row();
    env.tick();
    right.store.requestKnowledgePageUpdate({ projectRoot: env.projectRoot, slug: SLUG });
    const file = right.dump();
    expect(file.tables.knowledge_pages[0]).toMatchObject({ version: 0, sections_json: "[]" });

    left.load(file);

    expect(left.row()).toEqual(before);
    again(left, file);
  });

  // A removal made without knowing the link here leaves that link, whichever came later.
  it.each([
    ["removed from the other Session, before the link here", "removed first", true],
    ["removed from the other Session, after the link here", "linked first", true],
    ["the link both have was removed", "same", false],
  ])("judges a pending Session by the links left after the import: %s", (_, order, pending) => {
    const env = setup();
    const { left, a, b } = env.written();
    const x = left.finalize(["src/z.ts"], at(12, 30));
    // A save that reads x and stops before it: the reviewed revision is past x, the position is not.
    left.save({
      reviewToken: left.read().reviewToken,
      upsertSections: [section("A", [a], "Reworded.")],
      checkedThroughSessionId: b,
    });
    const [from, to] = order === "same" ? [a, x] : [x, a];
    if (order === "same") left.link(a, x);
    const right = env.machine(left.dump());
    if (order === "linked first") left.link(a, x);
    if (order !== "same") right.link(from, to);
    right.link(from, to, false);
    if (order === "removed first") left.link(a, x);
    right.finalize(["src/a.ts"], at(13));
    right.drain();

    const file = right.dump();
    left.load(file);

    expect(left.drain().has(x)).toBe(pending);
    again(left, file);
  });

  it.each(["an existing page", "a page new here"])(
    "stops before a pending Session an earlier schema's file does not carry: %s",
    (where) => {
      const env = setup();
      const start = env.machine();
      const a = start.finalize(["src/a.ts"], at(10));
      if (where === "an existing page") start.create([section("A", [a])]);
      const right = env.machine(start.dump());
      const mine = start.finalize(["src/a.ts"], at(12, 30));
      const unrelated = start.finalize(["src/q.ts"], at(12, 20));
      right.finalize(["src/a.ts"], at(13));
      if (where === "an existing page") {
        right.save({ reviewToken: right.read().reviewToken, sections: [section("A", [a], "Newer.")] });
        right.drain();
      } else {
        right.create([section("A", [a], "Newer.")]);
      }

      const result = start.load({ ...right.dump(), schemaVersion: 71 });

      expect(start.row().s).toContain("Newer.");
      expect(result.knowledgePagesConfirmedUnrelated).toBe(1);
      const given = start.drain();
      expect([given.has(mine), given.has(unrelated)]).toEqual([true, false]);
    },
  );

  it("previews the page it will write when only the reviewed revision moves", () => {
    // Ids are random, and the order of the file's rows follows them: try until a vouched row comes first.
    let moved = 0;
    for (let attempt = 0; attempt < 30 && moved === 0; attempt += 1) {
      const env = setup();
      const { left } = env.written();
      const right = env.machine(left.dump());
      left.finalize(["src/a.ts"], at(13));
      left.drain();
      right.finalize(["src/a.ts"], at(11, 1));
      right.drain();
      right.finalize(["src/a.ts"], at(11, 2));
      const file = right.dump();
      const before = left.row();
      const preview = left.store.previewProjectDataImport({ bundle: file, strategy: "newer-wins" });
      const result = left.load(file);
      const writes = left.row().r === before.r ? 0 : 1;
      expect([preview.updates.knowledge_pages, result.updates.knowledge_pages]).toEqual([writes, writes]);
      moved += writes;
    }
    expect(moved).toBe(1);
  });
});
