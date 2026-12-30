// pending(q) ⟺ no answer had seen q, whatever entry wrote and in whatever order files were exchanged (#609).
import { beforeEach, describe, expect, it } from "vitest";
import { PROJECTIONS } from "../../packages/storage/src/index.js";
import { rebuildProjectionOn } from "../../packages/storage/src/projector/maintenance.js";
import {
  isProjectionCurrent,
  resetProjection,
  runProjectionSlice,
} from "../../packages/storage/src/projector/projector.js";
import { attentionPage, shownReminders } from "../helpers/attention-pages.js";
import { buildProjections } from "../helpers/build-projections.js";
import { IMPORT_PATHS, importInputThrough } from "../helpers/import-paths.js";
import { exchange, holdClock, PageComputer, SLUG, tick } from "../helpers/page-request-world.js";

const STRATEGIES = ["merge", "newer-wins"] as const;
let a: PageComputer;

beforeEach(() => {
  holdClock();
  a = PageComputer.withProject();
});

/** Each way to answer: what its reader is shown first, and the write that follows. */
const ANSWERS: ReadonlyArray<[string, (computer: PageComputer) => () => { outcome: string }]> = [
  [
    "an Agent's save",
    (c) =>
      (
        (token) => () =>
          c.save(token)
      )(c.read().reviewToken),
  ],
  [
    "an Agent's check",
    (c) =>
      (
        (token) => () =>
          c.check(token)
      )(c.read().reviewToken),
  ],
  [
    "a Web save",
    (c) =>
      (
        (page) => () =>
          c.webSave(page)
      )(c.page()),
  ],
  [
    "a Web check",
    (c) =>
      (
        (page) => () =>
          c.webAnswer(page, "checked")
      )(c.page()),
  ],
  [
    "a Web withdrawal",
    (c) =>
      (
        (page) => () =>
          c.webAnswer(page, "cancelled")
      )(c.page()),
  ],
];
const DONE = [
  "knowledge_page_saved",
  "knowledge_page_checked",
  "knowledge_page_updated",
  "knowledge_page_requests_answered",
];

/** The page's reminders in the list and among those put away, and how often the Agent's start-of-work context names it. */
function listed({ store, projectId, root }: PageComputer) {
  const shown = (view?: "suppressed") =>
    shownReminders(attentionPage(store, { projectId, kind: "knowledge_page", view }).items).map(
      ({ target }) => target.slug,
    );
  const context = store.getContext(root);
  if (!("pendingRequests" in context)) throw new Error(context.outcome);
  return {
    shown: shown(),
    putAway: shown("suppressed"),
    agent: (context.pendingRequests.knowledgePages ?? []).map(({ slug }) => slug),
  };
}

/** Puts the reminder of the page away, as the Web does. */
function hideReminder({ store, projectId }: PageComputer): void {
  const [item] = shownReminders(attentionPage(store, { projectId, kind: "knowledge_page" }).items);
  const { kind, sourceId, sourceRevision, preference } = item!;
  const choice = { projectId, kind, sourceId, sourceRevision, expectedRevision: preference!.revision };
  expect(store.updateAttentionPreference({ ...choice, action: "hide" }).outcome).toBe("attention_preference");
}

describe("an answer to update requests", () => {
  it.each(ANSWERS)("%s settles what its read showed and nothing that came after", (_, answer) => {
    a.writePage();
    const seen = [a.request(), (tick(), a.request())];
    const write = answer(a);
    // In the read's own millisecond: only the id tells the two apart.
    const later = a.request();
    expect(DONE).toContain(write().outcome);
    expect(a.pending()).toEqual([later]);
    const answers = new Set(a.rows().flatMap((row) => (seen.includes(row.id) ? [row.answered_by] : [])));
    expect(answers.size).toBe(1);
  });

  it("names the version that answered, or how it was answered without one", () => {
    a.writePage();
    const answered = (id: string) => a.rows().find((row) => row.id === id)!.answered_by;
    const [first, second, third] = [a.request()].flatMap((id) => {
      const token = a.read().reviewToken;
      a.save(token);
      const next = a.request();
      a.check(a.read().reviewToken);
      const last = a.request();
      a.webAnswer(a.page(), "cancelled");
      return [id, next, last];
    }) as [string, string, string];
    const versions = a.store.databaseHandle.prepare("SELECT id FROM knowledge_page_versions").all() as { id: string }[];
    expect(versions.map(({ id }) => id)).toContain(answered(first));
    expect(answered(second)).toMatch(/^checked:/);
    expect(answered(third)).toMatch(/^cancelled:/);
  });

  it("asks once per call: a repeated request is a second one", () => {
    expect(new Set([a.request(), a.request()]).size).toBe(2);
    expect(a.pending()).toHaveLength(2);
  });

  it("shows the oldest 10 and settles those, then the rest", () => {
    a.writePage();
    const ids = Array.from({ length: 12 }, () => (tick(), a.request()));
    const { page, reviewToken } = a.read();
    expect("updateRequests" in page && page.updateRequests?.map(({ id }) => id)).toEqual(ids.slice(0, 10));
    expect(page).toMatchObject({ updateRequestsWaiting: 12 });
    expect(a.page().updateRequestedAt).toBe(a.rows().find(({ id }) => id === ids[11])!.requested_at);
    expect(reviewToken.length).toBeLessThan(1000);
    a.save(reviewToken);
    expect(a.pending()).toEqual(ids.slice(10).sort());
    expect(a.read().page).toMatchObject({ updateRequestsWaiting: 2 });
    a.webSave(a.page());
    expect(a.pending()).toEqual([]);
    expect(a.page()).not.toHaveProperty("updateRequestedAt");
    expect(a.page()).not.toHaveProperty("updateRequests");
    expect(a.page()).not.toHaveProperty("updateRequestsWaiting");
  });

  it("settles nothing without having shown it: no token, a part of the page, a section update", () => {
    a.writePage();
    const id = a.request();
    tick();
    expect(a.save()).toMatchObject({ outcome: "knowledge_page_saved" });
    expect(a.check(a.read({ headings: ["Rules"] }).reviewToken).outcome).toBe("knowledge_page_checked");
    expect(a.updateSection(a.read().reviewToken).outcome).toBe("knowledge_page_saved");
    const { id: pageId, version } = a.page();
    a.store.updateKnowledgePage({ pageId, baseVersion: version, sections: a.sections() });
    a.store.answerKnowledgePageRequests({ pageId, answer: "checked", requestIds: ["unknown"] });
    expect(a.pending()).toEqual([id]);
  });

  it("settles nothing when it is refused, and nothing more when it is sent again", () => {
    a.writePage();
    const first = a.request();
    const [won, lost] = [a.read().reviewToken, a.read().reviewToken];
    const sent = [won, "won", a.sections()] as const;
    a.save(...sent);
    const later = a.request();
    expect(a.save(lost).outcome).toBe("version_conflict");
    expect(a.pending()).toEqual([later]);
    // The answer of the first save was lost on its way, so the Agent sends the same save again.
    expect(a.save(...sent).outcome).toBe("knowledge_page_saved");
    expect(a.pending()).toEqual([later]);
    expect(a.page().version).toBe(2);
    a.save(a.read().reviewToken);
    expect(a.pending()).toEqual([]);
    expect(first).not.toBe(later);
  });

  it("reaches the requests of its own page only", () => {
    a.writePage();
    const id = a.request();
    const other = a.store.requestKnowledgePageUpdate({
      projectRoot: a.root,
      slug: "release",
      title: "Release",
      question: "How is it released?",
    });
    if (other.outcome !== "knowledge_page_update_requested") throw new Error(other.outcome);
    expect(
      a.store.answerKnowledgePageRequests({ pageId: other.page.id, answer: "checked", requestIds: [id] }),
    ).toMatchObject({
      outcome: "knowledge_page_requests_answered",
      answered: 0,
    });
    expect(a.pending()).toHaveLength(2);
    expect(a.store.answerKnowledgePageRequests({ pageId: "none", answer: "checked", requestIds: [id] }).outcome).toBe(
      "not_found",
    );
  });

  it("goes with its page", () => {
    const page = { projectRoot: a.root, slug: "release", title: "Release", question: "How is it released?" };
    const asked = a.store.requestKnowledgePageUpdate(page);
    if (asked.outcome !== "knowledge_page_update_requested") throw new Error(asked.outcome);
    const kept = a.request();
    expect(a.store.deleteKnowledgePage(asked.page.id).outcome).toBe("knowledge_page_deleted");
    expect(a.rows().map(({ id }) => id)).toEqual([kept]);
  });
});

describe.each(IMPORT_PATHS)("update requests of two computers, %s", (path) => {
  it.each(STRATEGIES)("are the union of both, an answer on either side counting (%s)", (strategy) => {
    a.writePage();
    const both = a.request();
    const b = a.twin();
    tick();
    const [onA, onB] = [a.request(), b.request()];
    tick();
    // b answers the shared one and its own; a's is not known there.
    b.webAnswer(b.page(), "cancelled");
    expect(exchange(a, b, strategy, path)).toBeLessThanOrEqual(2);
    for (const computer of [a, b]) expect(computer.pending()).toEqual([onA]);
    expect(a.rows()).toEqual(b.rows());
    expect(a.rows().map(({ id }) => id)).toEqual(expect.arrayContaining([both, onA, onB]));
  });

  it.each(STRATEGIES)("take the smaller of two answers, so both end with one (%s)", (strategy) => {
    a.writePage();
    const id = a.request();
    const b = a.twin();
    tick();
    a.save(a.read().reviewToken);
    b.webAnswer(b.page(), "checked");
    const answers = [a, b].map((computer) => computer.rows().find((row) => row.id === id)!.answered_by!);
    expect(new Set(answers).size).toBe(2);
    exchange(a, b, strategy, path);
    for (const computer of [a, b])
      expect(computer.rows().find((row) => row.id === id)!.answered_by).toBe(answers.sort()[0]);
  });

  it("keeps an answer when a file from before it comes in", () => {
    a.writePage();
    const id = a.request();
    const before = a.file();
    tick();
    a.check(a.read().reviewToken);
    const answered = a.rows();
    for (const strategy of STRATEGIES) expect(a.take(before, strategy, path).changed).toBe(false);
    expect(a.rows()).toEqual(answered);
    expect(a.pending()).not.toContain(id);
  });

  it("follows ids and not clocks: a request a slow computer made is no older for it", () => {
    a.writePage();
    const b = a.twin();
    a.request();
    const { reviewToken } = a.read();
    a.save(reviewToken);
    // b's clock is an hour behind, so its request carries a time before the answer a gave to another one.
    tick(-3_600_000);
    const slow = b.request();
    tick(3_601_000);
    exchange(a, b, "newer-wins", path);
    for (const computer of [a, b]) expect(computer.pending()).toEqual([slow]);
  });

  it("keeps the request a save shares its millisecond with, and the second import writes nothing", () => {
    a.writePage();
    const empty = PageComputer.withProject();
    const { reviewToken } = a.read();
    a.save(reviewToken);
    const id = a.request();
    const file = a.file();
    const first = empty.take(file, "newer-wins", path);
    expect(first.changed).toBe(true);
    const held = () => ({
      rows: empty.rows(),
      versions: empty.store.databaseHandle.prepare("SELECT id, version FROM knowledge_page_versions ORDER BY id").all(),
      page: empty.store.databaseHandle.prepare("SELECT * FROM knowledge_pages").get(),
    });
    const state = held();
    expect(state.page).toMatchObject({ version: 2 });
    expect(state.versions).toHaveLength(2);
    expect(empty.pending()).toEqual([id]);
    const again = empty.take(file, "newer-wins", path);
    const written = [again.additions, again.updates, again.conflicts].flatMap((counts) => Object.values(counts));
    expect([again.changed, ...written.filter((count) => count !== 0)]).toEqual([false]);
    expect(held()).toEqual(state);
  });

  it.each(STRATEGIES.flatMap((strategy) => [0, 1].map((later) => ({ strategy, later }))))(
    "previews what it then does, sent once and again: $strategy, a request $later ms after the save",
    ({ strategy, later }) => {
      a.writePage();
      const old = a.twin();
      a.save(a.read().reviewToken);
      tick(later);
      const id = a.request();
      const file = a.file();
      // One computer that holds the page as it was, and one that holds nothing.
      for (const computer of [old, PageComputer.withProject()]) {
        for (const writes of [true, false]) {
          const preview = computer.store.previewProjectDataImport(importInputThrough(path, file, { strategy }));
          const result = computer.take(file, strategy, path);
          const { additions, updates, conflicts, changed } = result;
          expect(preview).toMatchObject({ additions, updates, conflicts, writesData: changed });
          expect(changed).toBe(writes);
          expect((additions.knowledge_page_update_requests ?? 0) > 0).toBe(writes);
          expect(computer.pending()).toEqual([id]);
        }
      }
    },
  );

  /** Takes one file three times: `waiting` stays what the first import left, and the two after it write nothing. */
  function takeThrice(to: PageComputer, from: PageComputer, waiting: string[]): void {
    const file = from.file();
    const held = () => [
      to.rows(),
      to.store.databaseHandle.prepare("SELECT * FROM knowledge_pages").all(),
      to.store.databaseHandle.prepare("SELECT id, version FROM knowledge_page_versions ORDER BY id").all(),
      to.store.databaseHandle.prepare("SELECT data_revision FROM change_revisions").get(),
    ];
    to.take(file, "newer-wins", path);
    expect(to.pending()).toEqual(waiting);
    expect((to.page().updateRequests ?? []).map(({ id }) => id)).toEqual(waiting);
    const state = held();
    for (const time of ["second", "third"]) {
      const again = to.take(file, "newer-wins", path);
      const written = [again.additions, again.updates, again.conflicts].flatMap((counts) => Object.values(counts));
      expect([again.changed, ...written.filter((count) => count !== 0)], time).toEqual([false]);
      expect(held(), time).toEqual(state);
    }
  }

  // The time a page held was cleared by the first import of these files and written back by the second.
  it("keep a request a later web save had not seen, however often its file comes in", () => {
    a.request();
    const b = a.twin();
    tick();
    a.webSave(a.page());
    tick();
    const id = a.request();
    tick();
    b.webSave(b.page());
    tick();
    takeThrice(b, a, [id]);
    takeThrice(a, b, [id]);
  });

  it("do not bring back a request a web save answered, from a computer that never wrote the page", () => {
    a.request();
    const b = a.twin();
    tick();
    b.webSave(b.page());
    tick();
    takeThrice(b, a, []);
    takeThrice(a, b, []);
  });

  it("do not bring back a request a web save answered, from a computer that wrote the page before", () => {
    a.writePage().request();
    const b = a.twin();
    tick();
    b.webSave(b.page());
    tick();
    takeThrice(b, a, []);
    takeThrice(a, b, []);
  });

  it("leaves out the request of a page that is not here, and refuses another request under a held id", () => {
    a.writePage();
    a.request();
    const file = a.file();
    const [homeless] = file.tables.knowledge_page_update_requests!;
    const b = a.twin();
    file.tables.knowledge_page_update_requests!.push({ ...homeless!, id: "homeless", page_id: "no-such-page" });
    expect(b.take(file, "newer-wins", path).conflicts.knowledge_page_update_requests).toBe(1);
    expect(b.rows()).toEqual(a.rows());
    const moved = a.file();
    moved.tables.knowledge_page_update_requests![0]!.requested_at = "2031-01-01T00:00:00.000Z";
    expect(b.take(moved, "newer-wins", path).conflicts.knowledge_page_update_requests).toBe(1);
    expect(b.rows()).toEqual(a.rows());
  });

  // settled = unanswered ∩ shown; the reminder comes back ⟺ unanswered now ∖ unanswered when hidden ≠ ∅.
  it("bring a hidden reminder back for the request it was not hidden for, until that one is answered", () => {
    a.writePage();
    const b = a.twin();
    const first = a.request();
    const { reviewToken } = a.read();
    hideReminder(a);
    expect(listed(a)).toMatchObject({ shown: [], putAway: [SLUG] });
    // Asked offline in the same millisecond: no time and no count tells the two apart.
    const second = b.request();
    const askedAt = (computer: PageComputer, id: string) => computer.rows().find((row) => row.id === id)!.requested_at;
    expect(askedAt(b, second)).toBe(askedAt(a, first));

    const file = b.file();
    expect(a.take(file, "newer-wins", path).changed).toBe(true);
    expect(a.pending().sort()).toEqual([first, second].sort());
    const waiting = { shown: [SLUG], putAway: [], agent: [SLUG] };
    expect(listed(a)).toEqual(waiting);
    a.check(reviewToken);
    expect(a.take(file, "newer-wins", path).changed).toBe(false);

    const db = a.store.databaseHandle;
    const states: Record<string, () => void> = {
      rebuilding: () => {
        for (const projection of PROJECTIONS) {
          resetProjection(db, projection);
          runProjectionSlice(db, projection, "changes", { maxEntities: 1 });
          expect(isProjectionCurrent(db, projection)).toBe(false);
        }
      },
      "caught up": () => buildProjections(a.store),
      "rebuilt whole": () => {
        for (const projection of PROJECTIONS) expect(rebuildProjectionOn(db, projection)).toBe(true);
      },
    };
    for (const [state, enter] of Object.entries(states)) {
      enter();
      expect([state, a.pending(), listed(a)]).toEqual([state, [second], waiting]);
      expect(a.read().page).toMatchObject({ updateRequests: [{ id: second }] });
    }

    const before = a.file();
    a.save(a.read().reviewToken);
    for (const old of [before, file]) expect(a.take(old, "newer-wins", path).changed).toBe(false);
    expect(a.pending()).toEqual([]);
    expect(listed(a)).toEqual({ shown: [], putAway: [], agent: [] });
  });
});
