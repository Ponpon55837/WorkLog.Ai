import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageContext, ProjectDataExport } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const SLUG = "harbor";
const HARBOR = ["src/harbor.ts"];
const LANTERN = ["src/lantern.ts"];
const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const at = (hour: number, minute = 0) => new Date(Date.UTC(2030, 0, 1, hour, minute)).toISOString();
const sections = (sourceSessionIds: string[], content = "Rule.") => [{ heading: "Harbor", content, sourceSessionIds }];

/** Machines of one fictional project, each a store of its own; one made from a bundle starts with that import. */
function machines() {
  const root = mkdtempSync(join(tmpdir(), "wi-unread-citation-"));
  tempDirs.push(root);
  mkdirSync(join(root, "harbor"));
  const projectRoot = canonicalizeProjectRoot(join(root, "harbor"));
  const page = { projectRoot, slug: SLUG };
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.parse(at(12)));
  let serial = 0;
  const next = () => {
    vi.advanceTimersByTime(1000);
    return `key-${(serial += 1)}`;
  };

  return (bundle?: ProjectDataExport) => {
    const store = new WorkIntelligenceStore(join(root, `${next()}.db`));
    stores.push(store);
    if (bundle) store.importProjectData({ bundle });
    else store.addProject("Harbor", projectRoot);
    const db = (store as unknown as { db: DatabaseSync }).db;
    const { id: projectId } = db.prepare("SELECT id FROM projects").get() as { id: string };
    store.updateProject(projectId, { status: "tracked" });
    const row = () =>
      db.prepare("SELECT id, version, title, sections_json FROM knowledge_pages").get() as {
        id: string;
        version: number;
        title: string;
        sections_json: string;
      };
    const read = () => {
      next();
      const context = store.getKnowledgePageContext(page);
      if (context.outcome !== "knowledge_page_context") throw new Error(context.outcome);
      return context as KnowledgePageContext;
    };
    const save = (
      content: { sections: ReturnType<typeof sections> } | { upsertSections: ReturnType<typeof sections> },
    ) => {
      const { reviewToken } = read();
      const saved = store.saveKnowledgePage({ ...page, idempotencyKey: next(), reviewToken, ...content });
      if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
    };
    const mark = () => {
      const { reviewToken, sessions } = read();
      const last = sessions.filter(({ reasons }) => reasons?.includes("new")).at(-1)?.id;
      next();
      store.markKnowledgePageChecked({ ...page, reviewToken, ...(last ? { throughSessionId: last } : {}) });
    };
    const ask = () => {
      next();
      store.requestKnowledgePageUpdate({ ...page, title: "Harbor", question: "What rules the harbor?" });
    };
    return {
      row,
      save,
      mark,
      ask,
      finalize(changedFiles: string[], completedAt: string) {
        const result = store.finalizeSession({
          projectRoot,
          idempotencyKey: next(),
          title: "Fictional work",
          summary: "Fictional work.",
          changedFiles,
          completedAt,
          verification: { status: "passed" },
        });
        if (result.outcome !== "finalized") throw new Error(result.outcome);
        return result.session.id;
      },
      create(ids: string[]) {
        ask();
        save({ sections: sections(ids) });
        mark();
        mark();
      },
      web(content: ReturnType<typeof sections>) {
        next();
        const { id: pageId, version: baseVersion, title } = row();
        store.updateKnowledgePage({ pageId, baseVersion, title, sections: content });
      },
      files(sessionId: string, changedFiles: string[]) {
        next();
        store.updateSessionMetadata({ sessionId, changedFiles, changedFilesMode: "replace" });
      },
      /** What the next read lists as new or late. */
      pending: () =>
        read()
          .sessions.filter(({ reasons }) => reasons?.some((reason) => reason !== "source_changed"))
          .map(({ id }) => id),
      state() {
        const listed = store.listKnowledgePages({ projectRoot });
        if (listed.outcome !== "knowledge_pages") throw new Error(listed.outcome);
        return `${listed.items[0]!.status}/${listed.items[0]!.newSessionCount}`;
      },
      dump() {
        next();
        const exported = store.exportProjectData({ type: "project", projectId });
        return JSON.parse(JSON.stringify(exported)) as ProjectDataExport;
      },
      load(file: ProjectDataExport) {
        next();
        return store.importProjectData({ bundle: file, strategy: "newer-wins" });
      },
    };
  };
}

describe("a cited Session whose files changed after the page last listed it", () => {
  it.each(["same", "adopted", "control"])("is listed once dropped, whatever an import did before: %s", (kind) => {
    const make = machines();
    const here = make();
    const kept = here.finalize(HARBOR, at(9));
    const changed = here.finalize(LANTERN, at(10));
    here.create([kept, changed]);
    const there = make(here.dump());
    there.mark();
    here.files(changed, HARBOR);
    if (kind === "adopted") there.save({ sections: sections([kept, changed], "Reworded.") });
    there.finalize(HARBOR, at(11));
    there.mark();
    if (kind !== "control") here.load(there.dump());

    here.web(sections([kept], "Edited."));

    expect(here.pending()).toContain(changed);
  });

  it("stops the position an export carries before it", () => {
    const make = machines();
    const there = make();
    const kept = there.finalize(HARBOR, at(9));
    const changed = there.finalize(LANTERN, at(10));
    there.create([kept, changed]);
    there.files(changed, HARBOR);

    const here = make(there.dump());

    expect(here.pending()).toContain(changed);
  });

  it.each([false, true])("does not keep new Sessions pending through Web edits that keep it: changed %s", (change) => {
    const page = machines()();
    const kept = page.finalize(HARBOR, at(9));
    const changed = page.finalize(LANTERN, at(10));
    page.create([kept, changed]);
    if (change) page.files(changed, [...LANTERN, "src/quay.ts"]);
    for (const minute of [1, 2, 3]) page.finalize(HARBOR, at(11, minute));

    const states = [0, 1, 2].map((edit) => {
      page.web(sections([kept, changed], `Edit ${edit}.`));
      return page.state();
    });

    expect(states).toEqual(["fresh/0", "fresh/0", "fresh/0"]);
  });

  it.each([true, false])("is listed when it was never marked and Web edits drop it: kept first %s", (keptFirst) => {
    const page = machines()();
    const kept = page.finalize(HARBOR, at(9));
    page.create([kept]);
    const changed = page.finalize(LANTERN, at(10));
    page.save({ upsertSections: sections([kept, changed]) });
    page.files(changed, HARBOR);
    if (keptFirst) page.web(sections([kept, changed], "Kept."));

    page.web(sections([kept], "Dropped."));

    expect(page.pending()).toContain(changed);
  });

  it.each([
    ["the whole page", "listed"],
    ["one section", "listed"],
    ["the whole page after a mark", "listed"],
    ["the whole page, its change read before the edit", "read"],
    ["the whole page, changed and read again after the edit", "read again"],
  ])("is listed once an Agent drops it after a Web edit kept it, unless a read listed it: %s", (how, expected) => {
    const page = machines()();
    const kept = page.finalize(HARBOR, at(9));
    const changed = page.finalize(LANTERN, at(10));
    page.create([kept, changed]);
    page.files(changed, HARBOR);
    if (expected === "read") page.mark();
    page.web(sections([kept, changed], "Kept."));
    if (expected === "read again") page.files(changed, [...HARBOR, "src/quay.ts"]);
    if (expected === "read again" || how.endsWith("a mark")) page.mark();

    page.save(how === "one section" ? { upsertSections: sections([kept]) } : { sections: sections([kept]) });

    expect(page.pending()).toEqual(expected === "listed" ? [changed] : []);
    page.mark();
    expect(page.pending()).toEqual([]);
  });

  it.each(["late", "returned"])("is listed once an Agent drops it after a Web edit that left a %s one", (other) => {
    const page = machines()();
    const kept = page.finalize(HARBOR, at(9));
    const changed = page.finalize(LANTERN, at(10));
    page.create([kept, changed]);
    // Before the page's position and sharing no file with it, so only a later source of its file returns it.
    if (other === "returned") page.finalize(["src/quay.ts"], at(8));
    page.mark();
    page.files(changed, HARBOR);
    if (other === "late") page.finalize(HARBOR, at(8));
    else page.files(kept, [...HARBOR, "src/quay.ts"]);
    page.web(sections([kept, changed], "Kept."));
    expect(page.pending()).toHaveLength(1);

    page.save({ sections: sections([kept]) });

    expect(page.pending()).toEqual([changed]);
    page.mark();
    expect(page.pending()).toEqual([]);
  });
});

it("imports the same file of a page never written twice with nothing to report", () => {
  const make = machines();
  const here = make();
  const cited = here.finalize(HARBOR, at(9));
  here.ask();
  const there = make(here.dump());
  here.save({ sections: sections([cited]) });
  there.ask();
  const file = there.dump();
  const before = here.row().sections_json;

  const conflicts = [here.load(file), here.load(file)].map((result) => result.conflicts.knowledge_pages ?? 0);

  expect(here.row().sections_json).toBe(before);
  expect(conflicts).toEqual([0, 0]);
});
