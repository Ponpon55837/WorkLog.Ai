import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  KnowledgePageContext,
  KnowledgePageReviewContext,
  ProjectDataExport,
} from "../../packages/core/src/index.js";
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
      /** A whole save that carries no credential. */
      blind(content: ReturnType<typeof sections>) {
        store.saveKnowledgePage({ ...page, idempotencyKey: next(), sections: content });
      },
      reviewed: () =>
        (db.prepare("SELECT reviewed_through_revision AS r FROM knowledge_pages").get() as { r: number }).r,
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
      /** The sections a review-only read returns. */
      review() {
        next();
        const context = store.getKnowledgePageContext({ ...page, reviewOnly: true });
        if (!("sections" in context)) throw new Error(JSON.stringify(context).slice(0, 200));
        return (context as KnowledgePageReviewContext).sections;
      },
      void(sessionId: string, voided = true) {
        next();
        store.setSessionVoid({ sessionId, voided, reason: "Fixture." });
      },
      link(sessionId: string, relatedSessionId: string) {
        next();
        store.linkSessions({ sessionId, relatedSessionId, relation: "related", linked: true });
      },
      delete: (sessionId: string) => store.deleteSession(sessionId),
      forgetBasis: () => db.exec("UPDATE knowledge_pages SET review_basis_json = NULL"),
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

        // A Web edit is the user's own check of what the page cites; the other writes leave the source to be named.
        expect(page.named()).toEqual(how === "a Web edit" ? [] : [changed]);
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

  // A write that cites a source again is its check: only a change after that write names it.
  describe("after it left the page and came back", () => {
    /** Section Harbor cites `a`; section Lantern cites `x`, which then changes. */
    const twoSections = () => {
      const page = machines()();
      const a = page.finalize(HARBOR, at(1));
      const x = page.finalize(LANTERN, at(2));
      const both = (lantern: string, content = "Rule.") => [
        ...sections([a], content),
        { heading: "Lantern", content, sourceSessionIds: [lantern] },
      ];
      page.ask();
      page.save({ sections: both(x) });
      page.mark();
      page.mark();
      page.files(x, ["src/lantern.ts", "src/wick.ts"]);
      return { page, a, x, both };
    };

    it("is not named after a Web edit that drops it and another that cites it again", () => {
      const { page, a, x, both } = twoSections();

      page.web(both(a));
      page.web(both(x, "Cited again."));

      expect(page.named()).toEqual([]);
      page.files(x, ["src/lantern.ts", "src/pier.ts"]);
      expect(page.named()).toEqual([x]);
    });

    it("is not named once a mark judged it unrelated while no section cited it", () => {
      const { page, a, x, both } = twoSections();
      page.web(both(a, "Dropped."));
      const read = page.read();
      expect(read.sessions.map(({ id }) => id)).not.toContain(x);
      page.mark(undefined, read.reviewToken);

      page.web(both(x, "Cited again."));

      // The mark checked the content to its revision, and `x` had left the page: relevance alone judged it.
      expect(page.named()).toEqual([]);
    });

    it("by a mark whose read listed it among the Sessions, though no section cites it", () => {
      const { page, a, x, both } = twoSections();
      page.files(x, ["src/harbor.ts", "src/lantern.ts"]);
      page.web(both(a, "Dropped."));
      expect(page.pending()).toEqual([x]);
      page.mark();
      expect(page.pending()).toEqual([]);

      page.web(both(x, "Cited again."));

      expect(page.named()).toEqual([]);
    });

    it("is not named after it was voided while no section cited it", () => {
      const { page, a, x, both } = twoSections();
      page.void(x);
      page.web(both(a, "Dropped."));
      page.void(x, false);
      expect(page.pending()).not.toContain(x);

      page.web(both(x, "Cited again."));

      expect(page.named()).toEqual([]);
    });

    it("is not named after an import of the same page while it is voided", () => {
      const { page, a, x, both } = twoSections();
      page.void(x);
      page.web(both(a, "Dropped."));
      page.finalize(HARBOR, at(11));
      const file = page.dump();
      page.finalize(["src/elsewhere.ts"], at(11, 30));
      page.load(file);
      page.void(x, false);

      page.web(both(x, "Cited again."));

      expect(page.named()).toEqual([]);
    });

    it("is not named after section updates of focused reads that drop it and cite it again", () => {
      const { page, a, x, both } = twoSections();
      const lantern = (id: string, content: string) => ({ upsertSections: [both(id, content)[1]!] });
      page.web(both(x, "Edited."));

      page.save(lantern(a, "Dropped."), { headings: ["Lantern"] });
      page.save(lantern(x, "Cited again."), { headings: ["Lantern"] });

      expect(page.named()).toEqual([]);
    });

    it("is not named after a Session maintained the page and a Web edit", () => {
      const page = machines()();
      const a = page.finalize(HARBOR, at(1));
      page.create([a]);
      const c = page.finalize(HARBOR, at(10));
      page.save({ upsertSections: sections([a, c]) });
      page.files(c, ["src/harbor.ts", "src/pier.ts"]);

      page.finalize(HARBOR, at(5), [SLUG]);
      page.web(sections([a, c], "Edited."));

      expect(page.named()).toEqual([]);
    });
  });

  it("is named on a page that stores no basis until it is written, once an import brings a change older than it", () => {
    const machine = machines();
    const page = machine();
    const x = page.finalize(HARBOR, at(1));
    const other = machine(page.dump());
    other.files(x, ["src/harbor.ts", "src/pier.ts"]);
    page.create([x]);
    page.forgetBasis();
    page.load(other.dump());

    expect(page.named()).toEqual([x]);
    page.mark();
    expect(page.named()).toEqual([x]);
    page.web(sections([x], "Checked."));
    expect(page.named()).toEqual([]);
  });

  describe("across an import that stops the position before it", () => {
    /** `there` cites `x`, received again since. A crowd received later passes the position's revision over it. */
    const imported = (listed: boolean) => {
      const make = machines();
      const there = make();
      const a = there.finalize(HARBOR, at(1));
      const x = there.finalize(LANTERN, at(5));
      there.create([a, x]);
      there.files(x, ["src/lantern.ts", "src/wick.ts"]);
      for (let minute = 0; minute < 6; minute += 1) there.finalize([`src/crowd-${minute}.ts`], at(2, minute));
      const update = { sections: sections([a, x], "Rewritten.") };
      if (listed) there.save(update);
      else there.save(update, { headings: ["Harbor"] });
      if (listed) for (let round = 0; round < 3; round += 1) there.mark();
      const here = make(there.dump());
      return { here, x };
    };

    // A file carries no mark: the section's baseline there is the read its content was written from, after the change.
    it.each([false, true])("is not named from the file, whether or not its writer listed it: listed %s", (listed) => {
      const { here, x } = imported(listed);

      expect(here.named()).not.toContain(x);
    });

    it("is not named here once a machine with the same content listed it", () => {
      const make = machines();
      const there = make();
      const x = there.finalize(HARBOR, at(1));
      there.create([x]);
      const here = make(there.dump());
      there.files(x, ["src/harbor.ts", "src/pier.ts"]);
      there.save({ upsertSections: sections([x], "Rewritten.") });
      const file = there.dump();
      here.load(file);
      there.finalize(HARBOR, at(3));
      there.mark();
      there.mark();

      here.load(there.dump());

      expect(here.named()).toEqual([]);
    });
  });

  it("is named under its own section when two share a heading", () => {
    const page = machines()();
    const [x, y, ...rest] = Array.from({ length: 6 }, (_, i) => page.finalize([`src/${i}.ts`], at(1, i)));
    const content = "Rule. ".repeat(200);
    page.ask();
    page.save({
      sections: [x!, y!, ...rest].map((id, i) => ({
        heading: i < 2 ? "Harbor" : `Section ${i}`,
        content,
        sourceSessionIds: [id],
      })),
    });
    page.mark();
    page.mark();
    page.files(x!, ["src/0.ts", "src/pier.ts"]);
    page.files(y!, ["src/1.ts", "src/pier.ts"]);

    expect(page.review().map(({ changedSources }) => changedSources?.map((s) => s.sourceSessionId))).toEqual([
      [x],
      [y],
    ]);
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

it("stores a section update whose read stood at a deleted Session, after another reader moved the page on", () => {
  const page = machines()();
  const a = page.finalize(HARBOR, at(1));
  page.create([a]);
  const last = page.finalize(HARBOR, at(5));
  page.mark();
  page.void(last);
  page.delete(last);
  const { reviewToken } = page.read();
  page.finalize(HARBOR, at(6));
  page.mark();

  const saved = page.saveWith(reviewToken, { upsertSections: sections([a], "Kept.") });

  expect(saved.warnings).toHaveLength(1);
  expect(page.read().page.sections[0]!.content).toBe("Kept.");
  expect(page.state()).toBe("fresh/0");
});

describe("a source that left the page is judged by relevance, a written one is known to its writer", () => {
  const WICK = ["src/lantern.ts", "src/wick.ts"];
  const SHARED = ["src/harbor.ts", "src/lantern.ts"];
  const both = (a: string, l: string, content = "Rule.") => [
    ...sections([a], content),
    { heading: "Lantern", content, sourceSessionIds: [l] },
  ];
  /** Section Harbor cites `a`, section Lantern cites `x`; nothing is pending. */
  const two = (make = machines()) => {
    const page = make();
    const a = page.finalize(HARBOR, at(1));
    const x = page.finalize(LANTERN, at(2));
    page.ask();
    page.save({ sections: both(a, x) });
    page.mark();
    page.mark();
    return { page, a, x, make };
  };
  const tamper = (token: string, change: (payload: Record<string, unknown>) => void) => {
    const start = token.indexOf(".") + 1;
    const payload = JSON.parse(Buffer.from(token.slice(start), "base64url").toString()) as Record<string, unknown>;
    change(payload);
    return token.slice(0, start) + Buffer.from(JSON.stringify(payload)).toString("base64url");
  };

  it.each(["a Web edit", "a focused update", "a Web edit that cites another, then a focused update"])(
    "lists a changed source that still matters once dropped: by %s",
    (how) => {
      const { page, a, x } = two();
      const y = page.finalize(["src/elsewhere.ts"], at(3));
      page.mark();
      page.files(x, SHARED);
      const drop = () => page.save({ upsertSections: [both(a, a, "Dropped.")[1]!] }, { headings: ["Lantern"] });

      if (how === "a Web edit") page.web(both(a, a, "Dropped."));
      else if (how === "a focused update") drop();
      else {
        page.web(both(y, x, "Edited."));
        drop();
      }

      expect([page.named(), page.pending()]).toEqual([[], [x]]);
      page.mark();
      expect([page.state(), page.pending()]).toEqual(["fresh/0", []]);
    },
  );

  it("does not list an unchanged source that a focused update drops", () => {
    const { page, a, x } = two();
    page.files(x, SHARED);
    page.mark();

    page.save({ upsertSections: [both(a, a, "Dropped.")[1]!] }, { headings: ["Lantern"] });

    expect([page.state(), page.pending()]).toEqual(["fresh/0", []]);
  });

  it("knows a source its own update wrote in, once the receipt marked the page", () => {
    const { page, a, x } = two();
    page.files(x, WICK);
    page.web(both(a, a, "Dropped."));
    const { reviewToken } = page.read();
    const receipt = page.saveWith(reviewToken, { upsertSections: [both(a, x, "Again.")[1]!] }).reviewToken!;
    page.mark(undefined, receipt);

    expect(page.named()).toEqual([]);
  });

  it("does not vouch by a receipt for an arrival its own update made related", () => {
    const page = machines()();
    const a = page.finalize(HARBOR, at(1));
    const k = page.finalize(LANTERN, at(2));
    page.create([a]);
    page.web(sections([a], "Edited."));
    const z = page.finalize(LANTERN, at(4));
    const read = page.read();
    expect(read.sessions).toEqual([]);
    const receipt = page.saveWith(read.reviewToken, { upsertSections: [both(a, k)[1]!] }).reviewToken!;
    expect([page.state(), page.pending()]).toEqual(["has_new_data/1", [z]]);
    page.mark(undefined, receipt);
    expect(page.pending()).toEqual([z]);
    page.mark();
    expect([page.state(), page.pending()]).toEqual(["fresh/0", []]);
  });

  it.each([
    ["a whole save", "sections"],
    ["a section update", "upsertSections"],
    ["a Web edit", "web"],
  ])("lists a passed unrelated Session once %s makes it related", (_, how) => {
    const page = machines()();
    const a = page.finalize(HARBOR, at(1));
    const k = page.finalize(LANTERN, at(2));
    page.create([a]);
    const q = page.finalize(LANTERN, at(3));
    page.mark();
    expect(page.pending()).toEqual([]);

    if (how === "web") page.web(both(a, k));
    else if (how === "sections") page.save({ sections: both(a, k) });
    else page.mark({}, page.save({ upsertSections: [both(a, k)[1]!] }));

    expect([page.state(), page.pending()]).toEqual(["has_new_data/1", [q]]);
    page.mark();
    expect([page.state(), page.pending()]).toEqual(["fresh/0", []]);
  });

  it("lists a passed Session once a save leaves a section without a known file", () => {
    const page = machines()();
    const a = page.finalize(HARBOR, at(1));
    const empty = page.finalize([], at(2));
    page.create([a]);
    const q = page.finalize(["src/elsewhere.ts"], at(3));
    page.mark();

    page.save({ sections: both(a, empty) });

    expect([page.state(), page.pending()]).toEqual(["has_new_data/1", [q]]);
  });

  it("keeps the returned Sessions when a focused credential saves", () => {
    const page = machines()();
    const a = page.finalize(HARBOR, at(1));
    const k = page.finalize(LANTERN, at(2));
    page.create([a]);
    const q = page.finalize(LANTERN, at(3));
    page.mark();
    page.web(both(a, k));
    expect(page.pending()).toEqual([q]);

    page.save({ upsertSections: sections([a], "Focused.") }, { headings: ["Harbor"] });

    expect(page.pending()).toEqual([q]);
  });

  it.each(["mark", "Web edit"])("a stale save that drops a changed source: then a %s", (then) => {
    const { page, a, x } = two();
    const { reviewToken } = page.read();
    page.files(x, WICK);
    expect(page.saveWith(reviewToken, { sections: both(a, a, "Dropped.") }).warnings).toHaveLength(1);
    if (then === "mark") page.mark();
    page.web(both(a, x, "Again."));

    // Citing it again in a Web edit is its check.
    expect(page.named()).toEqual([]);
  });

  it("an import of the same content leaves an uncited source to relevance", () => {
    const { page, a, x, make } = two();
    page.files(x, WICK);
    page.web(both(a, a, "Dropped."));
    const there = make(page.dump());
    there.finalize(HARBOR, "2030-01-01T13:00:00.000Z");
    there.mark();
    page.load(there.dump());
    page.web(both(a, x, "Again."));

    expect(page.named()).toEqual([]);
  });

  it("does not name a source changed while voided once a Web edit cites it again", () => {
    const { page, a, x } = two();
    page.void(x);
    page.files(x, WICK);
    page.web(both(a, a, "Dropped."));
    page.void(x, false);
    page.web(both(a, x, "Again."));

    expect(page.named()).toEqual([]);
  });

  it("does not name a source a Web edit newly cites, late Sessions waiting", () => {
    const page = machines()();
    const a = page.finalize(HARBOR, at(1));
    page.create([a]);
    page.web(sections([a], "First."));
    for (let i = 0; i < 61; i += 1) page.finalize(HARBOR, new Date(Date.parse(at(2)) + i * 1000).toISOString());
    const y = page.finalize(LANTERN, at(1, 30));
    page.web(sections([a, y], "Web."));

    expect(page.named()).toEqual([]);
  });

  it.each(["a stale section update", "a save without a credential"])(
    "lists a changed source that maintenance passed, once %s drops it",
    (how) => {
      const { page, a, x } = two();
      page.files(x, SHARED);
      page.finalize(HARBOR, at(9), [SLUG]);

      if (how === "a save without a credential") page.blind(both(a, a, "Dropped."));
      else {
        const { reviewToken } = page.read({ headings: ["Lantern"] });
        page.files(a, ["src/harbor.ts", "src/pier.ts"]);
        const dropped = { upsertSections: [both(a, a, "Dropped.")[1]!] };
        // Stale, and the Session that maintained the page is still to be marked.
        expect(page.saveWith(reviewToken, dropped).warnings).toHaveLength(2);
      }

      expect(page.pending()).toEqual([x]);
    },
  );

  it("lists a changed source a Web edit dropped once the page can want it, not before", () => {
    const { page, a, x } = two();
    page.files(x, WICK);

    page.web(both(a, a, "Dropped."));
    expect(page.pending()).toEqual([]);
    page.files(a, WICK);

    expect(page.pending()).toEqual([x]);
    page.mark();
    expect([page.state(), page.pending()]).toEqual(["fresh/0", []]);
  });

  it("moves the revision by neither maintenance nor a Web edit while the late list is cut", () => {
    const page = machines()();
    const a = page.finalize(HARBOR, at(1));
    page.create([a]);
    page.web(sections([a], "First."));
    for (let i = 0; i < 201; i += 1) page.finalize(HARBOR, new Date(Date.parse(at(1)) - (i + 1) * 1000).toISOString());
    const before = page.reviewed();

    page.finalize(HARBOR, at(13), [SLUG]);
    page.web(sections([a], "Second."));

    expect(page.reviewed()).toBe(before);
  });

  it("names a source only a focused read's section update wrote in no sooner than a whole read", () => {
    const { page, a, x } = two();
    page.files(x, WICK);

    page.save({ upsertSections: sections([a], "Focused.") }, { headings: ["Harbor"] });

    expect(page.named()).toEqual([x]);
  });

  it("refuses a tampered position on a page never written", () => {
    const page = machines()();
    const a = page.finalize(HARBOR, at(1));
    page.ask();
    const token = tamper(page.read().reviewToken, (p) => Object.assign(p, { id: "nope", bd: "0".repeat(16) }));

    expect(() => page.saveWith(token, { sections: sections([a]) })).toThrow("invalid_review_token");
  });

  it.each([9e15, 1])("does not let a tampered revision %s hide a later change", (rv) => {
    const { page, x } = two();
    page.mark(
      undefined,
      tamper(page.read().reviewToken, (p) => Object.assign(p, { rv })),
    );

    expect(page.named()).toEqual([]);
    page.files(x, WICK);
    expect(page.named()).toEqual([x]);
  });
});

describe("a write that would pass a Session no read listed", () => {
  const lantern = (id: string, content = "Rule.") => [{ heading: "Lantern", content, sourceSessionIds: [id] }];

  it("does not let a receipt vouch for a late Session its read left out as unrelated", () => {
    const page = machines()();
    const a = page.finalize(LANTERN, at(1));
    const b = page.finalize(HARBOR, at(2));
    page.create([a]);
    page.save({ upsertSections: sections([b], "Moved to b.") });
    const x = page.finalize(LANTERN, at(1, 30));
    const read = page.read();
    expect(read.sessions.map(({ id }) => id)).not.toContain(x);
    const receipt = page.saveWith(read.reviewToken, { upsertSections: sections([a, b], "Both.") }).reviewToken!;
    expect(page.pending()).toEqual([x]);

    page.mark(undefined, receipt);

    expect([page.state(), page.pending()]).toEqual(["has_new_data/1", [x]]);
  });

  it("does so when the cited source got its file list after the page was marked", () => {
    const page = machines()();
    const a = page.finalize([], at(1));
    const k = page.finalize(LANTERN, at(2));
    page.create([a]);
    page.files(a, HARBOR);
    const x = page.finalize(LANTERN, at(1, 30));
    const read = page.read();
    expect(read.sessions.map(({ id }) => id)).not.toContain(x);
    const receipt = page.saveWith(read.reviewToken, { upsertSections: lantern(k) }).reviewToken!;
    expect(page.pending()).toEqual([x]);

    page.mark(undefined, receipt);

    expect([page.state(), page.pending()]).toEqual(["has_new_data/1", [x]]);
  });

  it("lists a changed source a Web edit drops, though maintenance passed it before the position did", () => {
    const page = machines()();
    const a = page.finalize(HARBOR, at(1));
    page.create([a]);
    const c = page.finalize(LANTERN, at(10));
    page.save({ upsertSections: sections([a, c]) });
    page.files(c, HARBOR);
    page.finalize(HARBOR, at(5), [SLUG]);

    page.web(sections([a], "Dropped."));

    expect(page.pending()).toEqual([c]);
  });

  /** A page whose section moved from `a` to `b`, a late `x` like `a`, and the receipt of a write that cites `a` again. */
  const cited = (old = false) => {
    const page = machines()();
    const a = page.finalize(LANTERN, at(1));
    const b = page.finalize(HARBOR, at(2));
    page.create([a]);
    page.save({ upsertSections: sections([b], "Moved to b.") });
    const x = page.finalize(LANTERN, at(1, 30));
    if (old) page.forgetBasis();
    const receipt = page.saveWith(page.read().reviewToken, { upsertSections: sections([a, b], "Both.") }).reviewToken!;
    return { page, a, b, x, receipt };
  };

  it("does not let the receipt of a further section update vouch for it either", () => {
    const { page, a, b, x, receipt } = cited();
    const further = page.saveWith(receipt, { upsertSections: sections([a, b], "Again.") }).reviewToken!;

    page.mark(undefined, further);

    expect(page.pending()).toEqual([x]);
  });

  it("does not let a receipt vouch for it on a page that stored no basis", () => {
    const { page, x, receipt } = cited(true);

    page.mark(undefined, receipt);

    expect(page.pending()).toEqual([x]);
  });

  it("does not let the receipt of a focused read vouch for it", () => {
    const page = machines()();
    const a = page.finalize(LANTERN, at(1));
    const b = page.finalize(HARBOR, at(2));
    page.create([b]);
    const x = page.finalize(LANTERN, at(1, 30));
    page.mark();
    expect(page.pending()).toEqual([]);
    const { reviewToken } = page.read({ headings: ["Harbor"] });
    const receipt = page.saveWith(reviewToken, { upsertSections: sections([a, b], "Both.") }).reviewToken!;

    page.mark(undefined, receipt);

    expect(page.pending()).toEqual([x]);
  });

  it("does not let a receipt vouch for a Session linked to a source after it was issued", () => {
    const page = machines()();
    const a = page.finalize(HARBOR, at(2));
    page.create([a]);
    const x = page.finalize(LANTERN, at(1, 30));
    const receipt = page.saveWith(page.read().reviewToken, { upsertSections: sections([a], "Again.") }).reviewToken!;
    page.link(x, a);

    expect(() => page.mark(undefined, receipt)).not.toThrow();

    expect(page.pending()).toEqual([x]);
  });

  it("lists a changed source dropped while it was void once it is back, and no more after a mark", () => {
    const page = machines()();
    const a = page.finalize(HARBOR, at(1));
    const x = page.finalize(LANTERN, at(2));
    page.create([a, x]);
    page.files(x, HARBOR);
    page.void(x);
    page.web(sections([a], "Dropped."));
    expect(page.pending()).toEqual([]);
    page.void(x, false);

    expect(page.pending()).toEqual([x]);
    page.mark();
    expect([page.state(), page.pending()]).toEqual(["fresh/0", []]);
  });
});
