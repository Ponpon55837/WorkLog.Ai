// Red team of "ask where time went back" (0792dc806, section 1), which is not in the product here. The files are what
// 1.7.36 itself saved, imported and exported. `it.fails` is wrong today and stays wrong, or goes red, with the rule.
import { readFileSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import type { ProjectDataExport } from "../../../packages/core/src/index.js";
import { FINDS, walkPageAsk, type AskSetting, type Find } from "./page-ask.js";
import { blank, bring, cleanup, conflicts, row, type Pc } from "./world.js";

afterAll(cleanup);

type Rules = Pick<AskSetting, "current" | "contains">;
const DECIDED: Rules = { current: "shown", contains: "held" };
const TRIED: Rules = { current: "shown", contains: "not one gone past" };

function walk(computers: number, steps: AskSetting["steps"], rules: Rules) {
  const both = [true, false].map((laterIdLast) => walkPageAsk({ computers, steps, laterIdLast, ...rules }));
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

  it("loses a right text to a history that holds it, and not where the other side has gone past that text", () => {
    expect(walkPageAsk({ computers: 2, steps: [6, 1], laterIdLast: true, ...DECIDED })[FINDS[0]].shortest).toBe(
      "B 存，A 存，A 時鐘倒退，A→B，A 存，A→B，全部升級，A→B",
    );
    expect(walk(2, [6, 2], TRIED)[FINDS[0]]).toBe(0);
  });
});

const texts = (sections: unknown) => (JSON.parse(String(sections)) as Array<{ content: string }>)[0]?.content;
const shown = (pc: Pc) => texts(row(pc, "knowledge_pages").sections_json);
const file = (name: string) =>
  JSON.parse(readFileSync(new URL(`./pages-of-1.7.36/${name}.json`, import.meta.url), "utf8")) as ProjectDataExport;
/** A new computer that takes the files one after another, and what it is told on the way. */
function takes(...names: readonly string[]): { pc: Pc; told: string[] } {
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
    const { pc, told } = takes("spec-O", ...[...order].map((name) => `spec-${name}`));
    return told.length > 0 || shown(pc) !== "A";
  }
  it.each(["ABC", "BAC", "BCA", "CBA"])("the text of A is not back after %s", (order) => {
    expect(isRight(order)).toBe(true);
  });
  it.fails.each(["ACB", "CAB"])("H: the text of A is not back after %s", (order) => {
    expect(isRight(order)).toBe(true);
  });
});
