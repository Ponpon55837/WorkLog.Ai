// Red team of asking a person where a page's time went back (`orderOfPage`). The files are what 1.7.36 itself saved,
// imported and exported.
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../../packages/core/src/index.js";
import { FINDS, walkPageAsk, type AskSetting, type Find } from "./page-ask.js";
import { blank, bring, cleanup, conflicts, fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);

type Rules = Pick<AskSetting, "current" | "contains">;
const DECIDED: Rules = { current: "shown", contains: "held" };
const TRIED: Rules = { current: "shown", contains: "not one gone past" };
/** The four rules of 7ead6ff24, and with the third read of the words and not of the version. */
const FOUR: Rules = { current: "shown", contains: "no such rule" };
const BY_WORDS: Rules = { current: "shown", contains: "no such rule, by its words" };

function walk(computers: number, steps: AskSetting["steps"], rules: Rules, restores = false) {
  const both = [true, false].map((laterIdLast) => walkPageAsk({ computers, steps, laterIdLast, restores, ...rules }));
  return Object.fromEntries(
    FINDS.map((name) => [name, both.reduce((sum, finds) => sum + finds[name].count, 0)]),
  ) as Record<Find, number>;
}

describe("asking where time went back, in every short history", () => {
  it("is right and asks nothing where every version was saved by it", () => {
    for (const [computers, steps] of [
      [2, 7],
      [3, 5],
    ] as const) {
      expect(Object.values(walk(computers, [0, steps], DECIDED))).toEqual(FINDS.map(() => 0));
    }
  });

  it("asks nothing where no version is dated before one it was saved over, 1.7 and its new numbers included", () => {
    expect(walk(2, [6, 2], DECIDED)["asked, no time went back"]).toBe(0);
    expect(walk(3, [5, 2], DECIDED)["asked, no time went back"]).toBe(0);
  });

  it("lets a text saved over win through a history that holds it, and not where the other side has gone past it", () => {
    const { shortest } = walkPageAsk({ computers: 2, steps: [6, 1], laterIdLast: true, ...DECIDED })[
      "lost at 1.7 before, and nothing tells"
    ];
    expect(shortest).toBe("B 存，A 存，A 時鐘倒退，A→B，A 存，A→B，全部升級，A→B");
    expect(walk(2, [6, 2], TRIED)["lost at 1.7 before, and nothing tells"]).toBe(0);
  });
});

describe("the four rules, in every short history", () => {
  it("are right and ask nothing where every version was saved by them, a text saved again included", () => {
    expect(Object.values(walk(2, [0, 7], FOUR, true))).toEqual(FINDS.map(() => 0));
    expect(Object.values(walk(3, [0, 5], FOUR, true))).toEqual(FINDS.map(() => 0));
  });

  it("lose nothing after 1.7, ask only where time went back, and once", () => {
    const only = (finds: Record<Find, number>) => FINDS.filter((name) => finds[name] > 0);
    expect(only(walk(2, [6, 2], FOUR))).toEqual(["asked"]);
    expect(only(walk(2, [5, 3], FOUR, true))).toEqual(["asked"]);
    expect(only(walk(3, [5, 1], FOUR, true))).toEqual(["asked"]);
  });

  it("ask again for good where the third looks for the words and not for the version", () => {
    expect(walk(2, [5, 3], BY_WORDS, true)["asked again after the answer"]).toBeGreaterThan(0);
  });
});

const texts = (sections: unknown) => (JSON.parse(String(sections)) as Array<{ content: string }>)[0]?.content;
const shown = (pc: Pc) => texts(row(pc, "knowledge_pages").sections_json);
const SAMPLES = { contained: "../../fixtures/page-order/", spec: "./pages-of-1.7.36/" };
const file = (name: `${keyof typeof SAMPLES}-${string}`) => {
  const folder = SAMPLES[name.startsWith("spec") ? "spec" : "contained"];
  return JSON.parse(readFileSync(new URL(`${folder}${name}.json`, import.meta.url), "utf8")) as ProjectDataExport;
};
/** A new computer that takes the files one after another, and what it is told on the way. */
function takes(...names: ReadonlyArray<Parameters<typeof file>[0]>): { pc: Pc; told: string[] } {
  const pc = blank("N");
  const told = names.flatMap((name) => {
    const bundle = file(name);
    pc.projectId = String(bundle.tables.projects[0]!.id);
    return conflicts(bring(pc, bundle));
  });
  return { pc, told };
}

describe("the files of 1.7.36", () => {
  // A saved "V" over "U" under a clock gone back. B had "W" apart, took "U", then "V": it numbered V, W, U, showed "U".
  it("hold a page that shows a text saved over, as its last version by number and by time", () => {
    const { pc } = takes("contained-B");
    const versions = pc.db
      .prepare("SELECT sections_json, created_at FROM knowledge_page_versions ORDER BY version")
      .all();
    expect(versions.map(({ sections_json }) => texts(sections_json))).toEqual(["V", "W", "U"]);
    expect(versions.map(({ created_at }) => created_at)).toEqual(versions.map(({ created_at }) => created_at).sort());
    expect(shown(pc)).toBe("U");
  });

  // Holds now. Goes red if a history that holds the other's always gives its text.
  it("H with the rule: A keeps the text it saved, or is asked, where it takes the file of B", () => {
    const { pc, told } = takes("contained-A", "contained-B");
    expect(told.length > 0 || shown(pc) === "V").toBe(true);
  });

  /** The orders of section 1: B saved over the text of A, under a clock gone back; C knows of neither. */
  function isRight(order: string): boolean {
    const { pc, told } = takes("spec-O", ...[...order].map((name) => `spec-${name}` as const));
    return told.length > 0 || shown(pc) !== "A";
  }
  it.each(["ABC", "ACB", "BAC", "BCA", "CAB", "CBA"])("the text of A is not back after %s", (order) => {
    expect(isRight(order)).toBe(true);
  });
});

// Holds now. Goes red if the version a page shows is looked for by its title and question as well: a request gives a
// page another title without a version of its own, so no version has all three and the page would never be in order.
describe("a page asked for again under another title", () => {
  const save = (pc: Pc, content: string) => {
    const { id, version } = row(pc, "knowledge_pages");
    const sections = [{ heading: "Rule", content, sourceSessionIds: [String(row(pc, "sessions").id)] }];
    const result = pc.store.updateKnowledgePage({ pageId: String(id), baseVersion: Number(version), sections });
    expect(result.outcome).toBe("knowledge_page_updated");
  };

  it("has no version of its title, and joins a later text with no question", () => {
    const a = first("A");
    save(a, "One");
    const b = twin(a, "B");
    a.store.requestKnowledgePageUpdate(
      { projectRoot: a.root, slug: "valves", title: "Valves", question: "Which?" },
      "web",
    );
    const { title } = row(a, "knowledge_pages");
    expect(title).toBe("Valves");
    expect(
      a.db.prepare("SELECT COUNT(*) AS n FROM knowledge_page_versions WHERE title = ?").get(title as string)!.n,
    ).toBe(0);
    save(b, "Two");
    expect(conflicts(bring(a, fileOf(b)))).toEqual([]);
    expect(shown(a)).toBe("Two");
  });
});
