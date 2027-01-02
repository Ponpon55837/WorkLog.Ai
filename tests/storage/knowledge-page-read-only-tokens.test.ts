import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageSection } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections } from "../helpers/build-projections.js";
import { shownReminders } from "../helpers/attention-pages.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * A review token comes from a read and from nothing else: a write hands none out, so a further write or mark is made
 * from another read, and counts only what that read showed (#659). The sources below are named `s` and `x`.
 */

const SLUG = "architecture";
const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const section = (heading: string, sourceSessionIds: string[], content = heading): KnowledgePageSection => ({
  heading,
  content,
  sourceSessionIds,
});

/** A page written from a read, of one fictional project with two Sessions. */
function page(sections: (s: string, x: string) => KnowledgePageSection[]) {
  vi.useFakeTimers({ toFake: ["Date"] });
  let now = Date.UTC(2030, 0, 1, 8);
  vi.setSystemTime(now);
  let skew = 0;
  const tick = () => vi.setSystemTime((now += 1000) + skew);
  /** Sets this computer's clock ahead of the true time by `ahead` milliseconds, for what follows. */
  const clock = (ahead: number) => {
    skew = ahead;
  };
  const directory = makeTemporaryDirectory("wi-read-only-tokens-");
  directories.push(directory);
  const projectRoot = join(directory, "apiary");
  mkdirSync(projectRoot);
  const store = new WorkIntelligenceStore(":memory:");
  buildProjections(store);
  stores.push(store);
  store.updateProject(store.addProject("Apiary", projectRoot).id, { status: "tracked" });
  let keys = 0;
  const key = () => `k-${(keys += 1)}`;
  const finalize = () => {
    tick();
    const result = store.finalizeSession({
      projectRoot,
      idempotencyKey: key(),
      title: "Fictional",
      summary: "Fictional.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  const s = finalize();
  const x = finalize();
  const read = (query: { headings?: string[]; query?: string } = {}) => {
    tick();
    const result = store.getKnowledgePageContext({ projectRoot, slug: SLUG, ...query });
    if (result.outcome !== "knowledge_page_context") throw new Error(result.outcome);
    return result.reviewToken!;
  };
  type Body = {
    sections?: KnowledgePageSection[];
    upsertSections?: KnowledgePageSection[];
    removeHeadings?: string[];
  };
  const save = (reviewToken: string | undefined, body: Body, idempotencyKey = key()) => {
    tick();
    return store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey,
      ...(reviewToken === undefined ? {} : { reviewToken }),
      ...body,
    });
  };
  const listed = () => {
    const result = store.listKnowledgePages({ projectRoot });
    if (result.outcome !== "knowledge_pages") throw new Error(result.outcome);
    return result.items[0]!;
  };
  /** The sources each section names, as `heading: [s, x]`. */
  const flags = () =>
    Object.fromEntries(
      (listed().reviewSections ?? []).map(({ heading, sources }) => [
        heading,
        sources.map(({ sourceSessionId }) => (sourceSessionId === s ? "s" : "x")),
      ]),
    );
  const correct = (sessionId: string) => {
    tick();
    store.updateSessionSummary({ sessionId, idempotencyKey: key(), summary: key() });
  };
  store.requestKnowledgePageUpdate({ projectRoot, slug: SLUG });
  save(read(), { sections: sections(s, x) });
  /** What a computer that imports the whole project names, the same way. */
  const elsewhere = () => {
    const to = new WorkIntelligenceStore(":memory:");
    stores.push(to);
    const projectId = store.listProjects()[0]!.id;
    tick();
    to.importProjectData({ bundle: store.exportProjectData({ projectIds: [projectId] }), strategy: "newer-wins" });
    to.updateProject(projectId, { status: "tracked" });
    const result = to.listKnowledgePages({ projectRoot });
    if (result.outcome !== "knowledge_pages") throw new Error(result.outcome);
    return Object.fromEntries(
      (result.items[0]!.reviewSections ?? []).map(({ heading, sources }) => [
        heading,
        sources.map(({ sourceSessionId }) => (sourceSessionId === s ? "s" : "x")),
      ]),
    );
  };
  return { store, projectRoot, s, x, key, tick, clock, read, save, listed, flags, correct, elsewhere };
}

const AB = (s: string, x: string) => [section("A", [s], "a"), section("B", [x], "b")];
const B = { headings: ["B"] };

describe("a section update hands out no token", () => {
  it("neither when it changes the page, nor when it changes nothing, nor when sent again", () => {
    const { x, read, save, listed } = page(AB);
    const body = { upsertSections: [section("B", [x], "b2")] };
    const changed = save(read(), body, "once");
    const same = save(read(), body);
    const again = save(read(), body, "once");

    for (const result of [changed, same, again]) {
      expect(result).toMatchObject({ outcome: "knowledge_page_saved" });
      expect(result).not.toHaveProperty("reviewToken");
    }
    expect(listed().version).toBe(2);
  });

  it("refuses a section update without a token, and writes nothing", () => {
    const { x, save, listed } = page(AB);

    const result = save(undefined, { upsertSections: [section("B", [x], "blind")] });

    expect(result).toMatchObject({ outcome: "invalid_review_token", code: "not_this_page" });
    expect(listed().version).toBe(1);
  });

  it("makes no version by saving an unshown section again as it is, and keeps its check", () => {
    const { s, x, correct, read, save, listed, flags } = page(AB);
    correct(s);
    for (let index = 0; index < 3; index += 1) save(read(B), { upsertSections: [section("A", [s], "a")] });

    expect([listed().version, flags()]).toEqual([1, { A: ["s"] }]);
    save(read({ headings: ["A"] }), { upsertSections: [section("A", [s], "a")] });
    expect([listed().version, flags()]).toEqual([2, {}]);
    expect(x).toBeDefined();
  });
});

/* Each write below is followed by another read: the flows that used the token a write handed back. */
describe("writing again from another read", () => {
  it("does not carry a check on to a section written after the one holding it was removed", () => {
    const { s, x, correct, read, save, flags } = page(AB);
    correct(s);
    const removed = save(read(B), { removeHeadings: ["A"] });
    expect(removed).not.toHaveProperty("reviewToken");

    save(read(B), { upsertSections: [section("B", [x, s])] });

    // No section of the second read cites `s`, so nothing was left unshown about it.
    expect(flags()).toEqual({});
  });

  it("keeps the check when both are one write", () => {
    const { s, x, correct, read, save, flags } = page(AB);
    correct(s);

    save(read(B), { removeHeadings: ["A"], upsertSections: [section("B", [x, s])] });

    expect(flags()).toEqual({ B: ["s"] });
  });

  it("judges a section that stopped citing a source, then cites it again, by the second read", () => {
    const { s, x, correct, read, save, flags } = page(AB);
    correct(s);
    expect(save(read(B), { upsertSections: [section("A", [x])] })).not.toHaveProperty("reviewToken");

    save(read(B), { upsertSections: [section("A", [s])] });

    expect(flags()).toEqual({});
  });

  it("keeps the check of the second of two sections under one heading, saved whole", () => {
    const { s, x, correct, read, save, flags } = page((s, x) => [
      section("A", [x], "alpha alpha"),
      section("A", [s], "beta"),
      section("C", [x], "gamma"),
    ]);
    correct(s);
    const first = save(read({ query: "alpha" }), { upsertSections: [section("A", [x], "alpha two")] });
    expect(first).not.toHaveProperty("reviewToken");

    save(read({ query: "alpha" }), {
      sections: [section("A", [x], "alpha two"), section("A", [s], "beta two"), section("C", [x], "gamma")],
    });

    expect(flags()).toEqual({ A: ["s"] });
  });

  it("gives no predecessor to a heading two sections share, shown or not", () => {
    const { s, x, correct, read, save, flags } = page((s, x) => [
      section("A", [s], "first"),
      section("A", [x], "second"),
      section("C", [s], "gamma"),
    ]);
    correct(s);

    save(read({ headings: ["A"] }), {
      sections: [section("A", [s], "first two"), section("A", [x], "second"), section("C", [s], "gamma")],
    });

    expect(flags()).toEqual({ A: ["s"], C: ["s"] });
  });

  it("keeps the check of a section whose heading is masked when saved again from a read that leaves it out", () => {
    const secret = `Key ghp_${"a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8"}`;
    const { s, correct, read, save, listed, flags } = page(AB);
    correct(s);
    save(read(B), { removeHeadings: ["A"], upsertSections: [section(secret, [s])] });
    const masked = listed().sections.at(-1)!.heading;
    expect(flags()).toEqual({ [masked]: ["s"] });

    save(read(B), { upsertSections: [section(masked, [s])] });

    expect(flags()).toEqual({ [masked]: ["s"] });
  });
});

describe("a section written while it has sources the read did not show", () => {
  it.each([
    ["a section update", (s: string) => ({ upsertSections: [section("A", [s], "blind")] })],
    [
      "a whole save that keeps the unshown section",
      (s: string, x: string) => ({ sections: [section("A", [s], "a"), section("B", [x, s], "b2")] }),
    ],
  ])("is no newer than them, so another computer names what this one does: %s", (_, body) => {
    const { s, x, correct, read, save, flags, elsewhere } = page(AB);
    correct(s);
    expect(elsewhere()).toEqual({ A: ["s"] });

    save(read(B), body(s, x));

    expect(Object.keys(flags())).toContain("A");
    expect(elsewhere()).toEqual(flags());
  });

  it("is no newer than the read, when the unshown section is from a faster clock", () => {
    const { s, x, correct, read, save, flags, elsewhere, clock } = page(AB);
    clock(7_200_000);
    save(read(), { upsertSections: [section("A", [s], "from a fast clock")] });
    clock(0);
    // Corrected before the read, so A is unshown and needs a check; and again after it.
    correct(s);
    const token = read(B);
    correct(s);

    save(token, { upsertSections: [section("B", [x, s], "b2")] });

    // A's time is after the correction; the file lowers it to the source's, so the other computer names both.
    expect(flags()).toEqual({ A: ["s"], B: ["s"] });
    expect(elsewhere()).toEqual(flags());
  });

  it("has no known time when an unshown section has none", () => {
    const { s, x, store, projectRoot, key, correct, read, save, listed } = page(AB);
    // Saved without a read, under another heading: nothing says when its content was read.
    store.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key(),
      sections: [section("A renamed", [s], "a"), section("B", [x], "b")],
    });
    correct(s);

    save(read(B), { upsertSections: [section("B", [x, s], "b2")] });

    expect(
      (listed().reviewSections ?? []).map(({ heading, sources }) => [heading, sources.flatMap((o) => o.reasons)]),
    ).toEqual([
      ["A renamed", ["source_state_unknown"]],
      ["B", ["source_state_unknown", "source_state_unknown"]],
    ]);
  });
});

describe("a token is of the database that issued it", () => {
  it("is refused by another database that holds the same page version", () => {
    const { store, projectRoot, x, tick, read, key } = page(AB);
    const projectId = store.listProjects()[0]!.id;
    const to = new WorkIntelligenceStore(":memory:");
    stores.push(to);
    tick();
    to.importProjectData({ bundle: store.exportProjectData({ projectIds: [projectId] }), strategy: "newer-wins" });
    to.updateProject(projectId, { status: "tracked" });

    const result = to.saveKnowledgePage({
      projectRoot,
      slug: SLUG,
      idempotencyKey: key(),
      reviewToken: read(),
      upsertSections: [section("B", [x], "carried over")],
    });

    expect(result).toMatchObject({ outcome: "invalid_review_token", code: "content_changed" });
  });
});

/* A conflict shows nothing, so it hands no token either: the writer reads again, and that read is all it is judged by. */
describe("a version conflict hands out no token", () => {
  /** The refusal of `body` sent with a token another write has overtaken. */
  const refused = (save: ReturnType<typeof page>["save"], token: string, body: Parameters<typeof save>[1]) => {
    const result = save(token, body);
    expect(result).toMatchObject({ outcome: "version_conflict" });
    expect(result).not.toHaveProperty("reviewToken");
    return result;
  };

  it("names the changed headings, and judges the retry by the read made after it", () => {
    const { s, x, correct, read, save, flags } = page(AB);
    correct(s);
    const old = read(B);
    save(read(B), { removeHeadings: ["A"] });
    const body = { upsertSections: [section("B", [x, s], "b2")] };

    expect(refused(save, old, body)).toMatchObject({ changedHeadings: ["A"] });
    expect(save(read(B), body)).toMatchObject({ outcome: "knowledge_page_saved" });

    // The later read holds no section citing `s`, as after the writer's own removal.
    expect(flags()).toEqual({});
  });

  it("judges two sections under one heading by the read made after the conflict", () => {
    const { s, x, correct, read, save, flags } = page((s, x) => [
      section("A", [x], "alpha"),
      section("A", [x], "beta"),
      section("C", [s], "gamma"),
    ]);
    correct(s);
    const old = read({ headings: ["A"] });
    save(read({ headings: ["A"] }), { sections: [section("A", [x], "alpha"), section("A", [s], "gamma moved")] });
    const body = { sections: [section("A", [x], "alpha"), section("A", [s], "mine")] };
    expect(flags()).toEqual({ A: ["s"] });

    refused(save, old, body);
    save(read({ headings: ["A"] }), body);

    // The second read showed both sections under the heading, the moved one with its check.
    expect(flags()).toEqual({});
  });

  it("names a source in a section rewritten blind after the page was checked on the Web", () => {
    const { store, s, x, correct, read, save, listed, flags } = page(AB);
    correct(s);
    const old = read(B);
    const current = listed();
    store.updateKnowledgePage({ pageId: current.id, baseVersion: current.version, sections: AB(s, x) });
    const body = { upsertSections: [section("A", [s], "blind")] };

    refused(save, old, body);
    expect(save(read(B), body)).toMatchObject({ outcome: "knowledge_page_saved" });

    // The Web edit is the person's own check, so only what changes after it is named.
    expect(flags()).toEqual({});
    correct(s);
    expect(flags()).toEqual({ A: ["s"] });
  });

  it("leaves a reminder shown when the first read's token is sent again after a Web check and a correction", () => {
    const { store, s, x, correct, read, save, listed, tick } = page(AB);
    const A = section("A", [s], "a2");
    const projectId = store.listProjects()[0]!.id;
    const items = (view?: "suppressed") => {
      const result = store.getAttention({ projectId, kind: "knowledge_page", ...(view ? { view } : {}), limit: 50 });
      if (result.outcome !== "attention") throw new Error(result.outcome);
      return shownReminders(result.items);
    };
    const state = () => (items().length ? "shown" : items("suppressed").length ? "hidden" : "none");
    const first = read();
    save(first, { upsertSections: [A] });
    correct(s);
    const item = items()[0]!;
    tick();
    store.updateAttentionPreference({
      projectId,
      kind: item.kind,
      sourceId: item.sourceId,
      sourceRevision: item.sourceRevision,
      expectedRevision: item.preference!.revision,
      action: "hide",
    });
    expect(state()).toBe("hidden");
    const current = listed();
    tick();
    store.updateKnowledgePage({
      pageId: current.id,
      baseVersion: current.version,
      sections: [A, section("B", [x], "b")],
    });
    expect(state()).toBe("none");
    correct(s);
    expect(state()).toBe("shown");

    refused(save, first, { upsertSections: [A] });

    expect(state()).toBe("shown");
  });
});

describe("sending a section back unchanged makes a version only when it takes a source off", () => {
  const twice = (s: string, x: string) => [section("A", [s], "a"), section("A", [x], "a2")];

  it("does not for a check named on another section of the same heading", () => {
    const { s, x, correct, read, save, listed, flags } = page(twice);
    correct(x);

    save(read(), { upsertSections: [section("A", [s], "a")] });

    expect(listed().version).toBe(1);
    expect(flags()).toEqual({ A: ["x"] });
  });

  it("does not for a source corrected after the read", () => {
    const { s, correct, read, save, listed, flags } = page(AB);
    correct(s);
    const token = read({ headings: ["A"] });
    correct(s);

    save(token, { upsertSections: [section("A", [s], "a")] });
    // The read is older than the correction, so only a source read since can come off.
    expect(flags()).toEqual({ A: ["s"] });
    expect(listed().version).toBe(1);
  });

  it("does not when an unshown section with no known time leaves the written one unknown too", () => {
    const { s, x, read, save, listed, flags } = page((s, x) => [
      section("A", [s, x], "a"),
      section("A", [x], "a2"),
      section("B", [s], "b"),
    ]);
    // With no read behind it and A repeated, both A lose their time, and so does B, which gains a citation. The
    // repeated A has no predecessor, so the x it cites may be the one B holds unread.
    save(undefined, { sections: [section("A", [s, x], "a"), section("A", [x], "a2"), section("B", [x], "b")] });
    const before = flags();
    const version = listed().version;

    save(read({ headings: ["A"] }), { upsertSections: [section("A", [s, x], "a")] });

    expect(flags()).toEqual(before);
    expect(listed().version).toBe(version);
  });

  it("does for the section it writes, whatever the other one of that heading names", () => {
    const { s, x, correct, read, save, listed, flags } = page(twice);
    correct(s);
    correct(x);

    save(read(), { upsertSections: [section("A", [s], "a")] });

    expect(listed().version).toBe(2);
    expect(flags()).toEqual({ A: ["x"] });
  });
});
