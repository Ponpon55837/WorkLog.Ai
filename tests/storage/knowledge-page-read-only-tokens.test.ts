import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgePageSection } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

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
  const tick = () => vi.setSystemTime((now += 1000));
  const directory = mkdtempSync(join(tmpdir(), "wi-read-only-tokens-"));
  directories.push(directory);
  const projectRoot = join(directory, "apiary");
  mkdirSync(projectRoot);
  const store = new WorkIntelligenceStore(":memory:");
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
  return { store, projectRoot, s, x, key, tick, read, save, listed, flags, correct };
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
