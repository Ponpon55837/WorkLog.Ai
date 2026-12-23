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
    const read = (focus: { headings?: string[] } = {}) => {
      next();
      const context = store.getKnowledgePageContext({ ...page, ...focus });
      if (context.outcome !== "knowledge_page_context") throw new Error(context.outcome);
      return context as KnowledgePageContext;
    };
    type Content = { sections: ReturnType<typeof sections> } | { upsertSections: ReturnType<typeof sections> };
    const saveWith = (reviewToken: string, content: Content) => {
      const saved = store.saveKnowledgePage({ ...page, idempotencyKey: next(), reviewToken, ...content });
      if (saved.outcome !== "knowledge_page_saved") throw new Error(saved.outcome);
      return saved;
    };
    const save = (content: Content, focus?: { headings: string[] }) =>
      saveWith(read(focus).reviewToken, content).reviewToken;
    const mark = (focus?: { headings?: string[] }, receipt?: string) => {
      const { reviewToken, sessions = [] } = receipt ? { reviewToken: receipt } : read(focus);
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
      read,
      saveWith,
      /** The cited Sessions the next read names as changed. */
      named: () => (read().page.reviewSections ?? []).flatMap(({ sources }) => sources.map((s) => s.sourceSessionId)),
      save,
      mark,
      ask,
      finalize(changedFiles: string[], completedAt: string, maintains: string[] = [], outcomes = ["Done."]) {
        const result = store.finalizeSession({
          projectRoot,
          idempotencyKey: next(),
          title: "Fictional work",
          summary: "Fictional work.",
          changedFiles,
          completedAt,
          verification: { status: "passed" },
          workSummary: { scope: [], outcomes, decisions: [], verification: [], nextSteps: [] },
          ...(maintains.length > 0 ? { maintainedKnowledgePages: maintains } : {}),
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
      reword(sessionId: string) {
        next();
        store.updateSessionSummary({ sessionId, idempotencyKey: next(), summary: "Reworded." });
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

  describe("kept by a write no read stands behind", () => {
    type Machine = ReturnType<ReturnType<typeof machines>>;
    const only = (page: Machine, kept: string) => page.save({ sections: sections([kept]) });
    const web = (page: Machine, kept: string) => page.web(sections([kept], "Dropped."));

    /** A page that cites `changed`, whose files changed since it was last given, and shows nothing of it. */
    function hidden(how: string) {
      const make = machines();
      const page = make();
      const kept = page.finalize(HARBOR, at(9));
      const changed = page.finalize(LANTERN, at(10));
      page.create([kept, changed]);
      const there = how === "an import" ? make(page.dump()) : undefined;
      (there ?? page).files(changed, HARBOR);
      if (there) {
        const file = there.dump();
        page.save({ sections: sections([kept, changed], "Rewritten.") });
        page.load(file);
      } else if (how === "a Web edit") {
        page.web(sections([kept, changed], "Kept."));
      } else {
        page.finalize(HARBOR, at(11), [SLUG]);
      }
      return { page, kept, changed };
    }

    const HIDDEN = ["a Web edit", "an import", "the maintaining Session"];

    it.each(HIDDEN.flatMap((how) => [only, web].map((drop) => [how, drop] as const)))(
      "is named by the next read and not given again once marked: %s, %o",
      (how, drop) => {
        const { page, kept, changed } = hidden(how);

        expect(page.named()).toEqual([changed]);
        page.mark();
        drop(page, kept);

        expect(page.pending()).toEqual([]);
        expect(page.state()).toBe("fresh/0");
      },
    );

    it.each(HIDDEN)("is listed after a drop that follows a focused read alone, which names nothing: %s", (how) => {
      for (const drop of ["save", "mark"]) {
        const { page, kept, changed } = hidden(how);

        if (drop === "save") page.save({ sections: sections([kept]) }, { headings: ["Harbor"] });
        else {
          page.mark({ headings: ["Harbor"] });
          web(page, kept);
        }

        expect(page.pending()).toEqual([changed]);
        page.mark();
        expect(page.pending()).toEqual([]);
      }
    });

    it.each(HIDDEN)("stays until a mark through section updates that name no cursor: %s", (how) => {
      const { page, kept, changed } = hidden(how);

      page.save({ upsertSections: sections([kept]) });

      expect(page.pending()).toEqual([changed]);
      page.mark();
      expect(page.pending()).toEqual([]);
    });
  });

  it("is not given again after a section update kept it and its receipt marked the page", () => {
    const page = machines()();
    const kept = page.finalize(HARBOR, at(9));
    const changed = page.finalize(LANTERN, at(10));
    page.create([kept, changed]);
    page.files(changed, HARBOR);

    const reviewToken = page.save({ upsertSections: sections([kept, changed], "Updated.") });
    page.mark({}, reviewToken);
    page.web(sections([kept], "Dropped."));

    expect(page.pending()).toEqual([]);
  });

  it("is not given again after a whole read for a requested update named it", () => {
    const page = machines()();
    const kept = page.finalize(HARBOR, at(9));
    const changed = page.finalize(LANTERN, at(10));
    page.create([kept, changed]);
    page.files(changed, HARBOR);
    page.web(sections([kept, changed], "Kept."));
    page.ask();

    page.save({ sections: sections([kept]) });

    expect(page.pending()).toEqual([]);
  });

  describe("whatever a credential did not deliver", () => {
    /** Two cited Sessions; `x` came to share the kept one's file, a Web edit kept both, and its summary changed since. */
    function changedTwice(summary: boolean) {
      const page = machines()();
      const x = page.finalize(LANTERN, at(1));
      const a = page.finalize(HARBOR, at(2));
      page.create([a, x]);
      page.files(x, HARBOR);
      page.web(sections([a, x], "Kept."));
      if (summary) page.reword(x);
      return { page, a, x };
    }

    it.each(["save", "mark, then a Web edit"])("a focused read delivers nothing of it: %s", (how) => {
      const { page, a, x } = changedTwice(true);
      const focus = { headings: ["Harbor"] };

      if (how === "save") page.save({ sections: sections([a]) }, focus);
      else {
        page.mark(focus);
        page.web(sections([a], "Dropped."));
      }

      expect([page.state(), page.pending()]).toEqual(["has_new_data/1", [x]]);
    });

    it("a section update's receipt does not vouch for what the update made pending", () => {
      const { page, a, x } = changedTwice(false);

      const receipt = page.save({ upsertSections: sections([a]) });
      expect(page.state()).toBe("has_new_data/1");
      page.mark({}, receipt);

      expect(page.pending()).toEqual([x]);
      page.mark();
      expect([page.state(), page.pending()]).toEqual(["fresh/0", []]);
    });

    it("a focused read's section update and its receipt still deliver nothing", () => {
      const { page, a, x } = changedTwice(false);

      page.mark({}, page.save({ upsertSections: sections([a]) }, { headings: ["Harbor"] }));

      expect(page.pending()).toEqual([x]);
    });

    it("a full read that lists 60 others names it", () => {
      const page = machines()();
      const x = page.finalize(LANTERN, at(1));
      const a = page.finalize(HARBOR, at(2));
      page.create([a, x]);
      for (let i = 0; i < 59; i += 1) page.finalize(HARBOR, at(3, i));
      page.web(sections([a, x], "Kept."));
      page.files(x, HARBOR);
      page.ask();

      const { sessions } = page.read();
      const named = page.named();

      expect(sessions).toHaveLength(60);
      expect(sessions.map(({ id }) => id)).not.toContain(x);
      expect(named).toEqual([x]);
    });
  });

  it("a section update that changes nothing says when its credential is stale", () => {
    const page = machines()();
    const kept = page.finalize(HARBOR, at(9));
    const other = page.finalize(LANTERN, at(10));
    const lantern = { heading: "Lantern", content: "Rule.", sourceSessionIds: [other] };
    page.create([kept]);
    page.save({ upsertSections: [lantern] });
    const { reviewToken } = page.read();
    page.files(kept, LANTERN);
    const before = page.row();

    const saved = page.saveWith(reviewToken, { upsertSections: [lantern] });

    expect(saved.warnings).toHaveLength(1);
    expect(page.row()).toEqual(before);
  });

  it("is named even when the read has no room for its preview", () => {
    const page = machines()();
    const kept = page.finalize(HARBOR, at(9));
    const changed = Array.from({ length: 60 }, (_, i) =>
      page.finalize(LANTERN, at(10, i), [], Array<string>(8).fill("A long fact. ".repeat(12))),
    );
    // A section cites at most 20 Sessions.
    const content = (text: string) =>
      [0, 20, 40].map((from) => ({
        heading: `Part ${from}`,
        content: text,
        sourceSessionIds: changed.slice(from, from + 20),
      }));
    page.create([kept]);
    page.save({ sections: content("First.") });
    for (const id of changed) page.files(id, HARBOR);
    page.web(content("Kept."));

    expect(page.read().truncated).toBe(true);
    expect(new Set(page.named())).toEqual(new Set(changed));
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
