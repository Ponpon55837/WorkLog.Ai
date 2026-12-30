// Red team of the page order proposed in 75d594355 (docs/experiments/p4-reimport/p4-page-order.diff), which is not in the
// product here. `it.fails` is wrong with it and without it; a plain test holds here and goes red once it is applied.
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../../packages/core/src/index.js";
import { bring, cleanup, conflicts, fileOf, first, openRequests, row, twin, type Pc } from "./world.js";

afterAll(cleanup);
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});
afterEach(() => {
  vi.useRealTimers();
});

let keys = 0;
const tick = () => vi.advanceTimersByTime(1000);
/** Runs `act` on a computer whose clock is off by that many minutes. */
function off<T>(minutes: number, act: () => T): T {
  const now = Date.now();
  vi.setSystemTime(now + minutes * 60_000);
  try {
    return act();
  } finally {
    vi.setSystemTime(now + 1000);
  }
}
const page = (pc: Pc) => row(pc, "knowledge_pages");
const textOf = (sections: unknown) => (JSON.parse(String(sections)) as Array<{ content: string }>)[0]?.content;
const shown = (pc: Pc) => textOf(page(pc).sections_json);
const history = (pc: Pc) =>
  pc.db
    .prepare("SELECT sections_json FROM knowledge_page_versions ORDER BY version")
    .all()
    .map((each) => textOf(each.sections_json));
function save(pc: Pc, content: string): void {
  tick();
  const { id, version } = page(pc);
  const sections = [{ heading: "Rule", content, sourceSessionIds: [String(row(pc, "sessions").id)] }];
  const result = pc.store.updateKnowledgePage({
    pageId: String(id),
    baseVersion: Number(version),
    sections,
    seenRequestIds: openRequests(pc),
  });
  expect(result.outcome).toBe("knowledge_page_updated");
}
const request = (pc: Pc) => {
  tick();
  pc.store.requestKnowledgePageUpdate({ projectRoot: pc.root, slug: "valves", title: "Page 0", question: "How?" });
};
const take = (to: Pc, from: Pc | ProjectDataExport) => {
  tick();
  return conflicts(bring(to, "tables" in from ? from : fileOf(from)));
};
/** What 1.7 stored under a clock that is behind: the last version dated before the one it was saved over. */
const dateLast = (pc: Pc, at: string) =>
  pc.db
    .prepare(
      "UPDATE knowledge_page_versions SET created_at = ? WHERE version = (SELECT MAX(version) FROM knowledge_page_versions)",
    )
    .run(at);

describe("a text of 1.7 dated before the one it was saved over", () => {
  /** A saved "Over" on "Under" in 1.7; C wrote a text apart and then took the file of B, which has "Under" alone. */
  function three(): Record<"a" | "b" | "c", Pc> {
    const a = first("A");
    const c = twin(a, "C");
    save(c, "Apart");
    save(a, "Under");
    const b = twin(a, "B");
    save(a, "Over");
    dateLast(a, "2029-12-31T00:00:00.000Z");
    expect(take(c, b)).toEqual([]);
    expect(shown(c)).toBe("Under");
    return { a, b, c };
  }

  it.fails("H: is not put back to the text it was saved over by a third computer", () => {
    const { a, c } = three();
    expect(take(c, a)).toEqual([]);
    expect(shown(c)).toBe("Over");
  });

  it("H: nor is a text saved after the upgrade", () => {
    const { a, c } = three();
    // A's clock is behind the one that made "Under", and right after the last version there is.
    off(-10, () => save(a, "After the upgrade"));
    expect(take(c, a)).toEqual([]);
    expect(shown(c)).toBe("After the upgrade");
  });

  it.fails("H: and two computers with one history end with one text", () => {
    const { a, c } = three();
    expect([take(c, a), take(a, c)]).toEqual([[], []]);
    expect([...history(a)].sort()).toEqual([...history(c)].sort());
    expect(shown(a)).toBe(shown(c));
  });
});

describe("a version dated later than it was saved", () => {
  /** A saved under a right clock; B, ten minutes behind, took it and saved over it. */
  function behind(): Record<"a" | "b", Pc> {
    const a = first("A");
    const b = twin(a, "B");
    save(a, "One");
    expect(take(b, a)).toEqual([]);
    off(-10, () => save(b, "Two"));
    return { a, b };
  }

  it("M with the proposal: a request made on B after the save stays when A takes both", () => {
    const { a, b } = behind();
    off(-9, () => request(b));
    expect(openRequests(b)).toHaveLength(1);
    expect(take(a, b)).toEqual([]);
    expect(shown(a)).toBe("Two");
    expect(openRequests(a)).toHaveLength(1);
  });

  it("M: a request made under a fast clock does not come back after it was answered", () => {
    const a = first("A");
    const b = twin(a, "B");
    save(a, "One");
    expect(take(b, a)).toEqual([]);
    off(60, () => request(b));
    expect(take(a, b)).toEqual([]);
    save(a, "The answer");
    expect(openRequests(a)).toEqual([]);
    expect(take(b, a)).toEqual([]);
    expect(shown(b)).toBe("The answer");
    expect(openRequests(b)).toEqual([]);
  });
});

describe("version numbers an import gives anew", () => {
  it("the same file twice changes nothing the second time, on either side", () => {
    const a = first("A");
    const b = twin(a, "B");
    save(a, "One");
    off(-10, () => save(b, "Two"));
    const [ofA, ofB] = [fileOf(a), fileOf(b)];
    for (const [to, file] of [
      [a, ofB],
      [b, ofA],
    ] as const) {
      expect(take(to, file)).toEqual([]);
      const before = [page(to), history(to)];
      expect(take(to, file)).toEqual([]);
      expect([page(to), history(to)]).toEqual(before);
    }
    expect(shown(a)).toBe(shown(b));
    expect(shown(a)).toBe(history(a).at(-1));
  });

  it("M: an Agent's save sent again under its key is still the same save", () => {
    const a = first("A");
    const section = (heading: string, content: string) => ({
      heading,
      content,
      sourceSessionIds: [String(row(a, "sessions").id)],
    });
    const { id } = page(a);
    const written = (pc: Pc, sections: unknown[]) => {
      tick();
      const { version } = page(pc);
      return pc.store.updateKnowledgePage({ pageId: String(id), baseVersion: Number(version), sections } as never);
    };
    expect(written(a, [section("Rule", "One"), section("Other", "Dry.")]).outcome).toBe("knowledge_page_updated");
    const b = twin(a, "B");
    // B's text falls between the two versions of A.
    expect(written(b, [section("Rule", "Between"), section("Other", "Wet.")]).outcome).toBe("knowledge_page_updated");
    tick();
    const context = a.store.getKnowledgePageContext({ projectRoot: a.root, slug: "valves" });
    const sent = {
      projectRoot: a.root,
      slug: "valves",
      idempotencyKey: `page-${(keys += 1)}`,
      reviewToken: (context as { reviewToken: string }).reviewToken,
      upsertSections: [section("Rule", "Two")],
    };
    // Sent again before the import, it is.
    for (let time = 0; time < 2; time += 1) {
      expect(a.store.saveKnowledgePage(sent as never).outcome).toBe("knowledge_page_saved");
    }
    expect(take(a, b)).toEqual([]);
    expect(a.store.saveKnowledgePage(sent as never).outcome).toBe("knowledge_page_saved");
  });
});
