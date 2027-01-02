// Every place that decides by whether a stored text can be read, with the side it takes there. The program finds the
// places; `stored-decisions.jsonl` says the rest. A new one, and one turned round that took no side, is red.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { decidingSources, scanDecisions, type DecisionPlace } from "../helpers/stored-decision-scan.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));

interface Ruling {
  readonly place: string;
  readonly asked: number;
  readonly reversed: number;
  readonly ruling: string;
  readonly why: string;
}

/**
 * What a text nobody can read does there. `possible` and `sure` are the two answers of `two-answers.ts`; `says` tells it,
 * `beside` leaves that to the same answer, `reader` to whoever asks.
 */
const RULINGS = new Set(["says", "refuses", "possible", "sure", "beside", "reader", "not_a_cell"]);
/** What a place that turns an answer round may not be: each leaves the side open, and there the sides change places. */
const NO_SIDE = new Set(["beside", "reader"]);

const LISTED = readFileSync(`${ROOT}tests/fixtures/stored-decisions.jsonl`, "utf8")
  .trim()
  .split("\n")
  .map((line) => JSON.parse(line) as Ruling);

const countsOf = (places: readonly Pick<DecisionPlace, "place" | "asked" | "reversed">[]) =>
  Object.fromEntries(places.map(({ place, asked, reversed }) => [place, { asked, reversed }]));

const scan = (text: string, file = "packages/storage/src/one.ts") =>
  scanDecisions([{ file, text }]).map(({ place, asked, reversed }) => ({ place, asked, reversed }));

describe("every decision made by whether a stored text can be read", () => {
  it("is listed, as often as it is made, and nothing else is", () => {
    const found = scanDecisions(decidingSources(ROOT));
    expect(found.length).toBeGreaterThan(300);
    expect(countsOf(LISTED)).toEqual(countsOf(found));
    expect(new Set(LISTED.map(({ place }) => place)).size).toBe(LISTED.length);
  });

  it("says what it does there, and takes a side where it turns the answer round", () => {
    expect(LISTED.filter(({ ruling, why }) => !RULINGS.has(ruling) || why.length < 20)).toEqual([]);
    expect(LISTED.filter(({ reversed, ruling }) => reversed > 0 && NO_SIDE.has(ruling))).toEqual([]);
  });

  it("is found where a condition names the unreadable, in code and in a template", () => {
    expect(scan("function one(row: Row) { return row.unreadable ? [] : row.items; }")).toEqual([
      { place: "one.ts one", asked: 1, reversed: 0 },
    ]);
    const page = '<script setup lang="ts">\nconst a = 1;\n</script>\n<template><p v-if="row.unreadable" /></template>';
    expect(scan(page, "apps/web/src/One.vue")).toEqual([
      { place: "apps/web/One.vue <template>", asked: 1, reversed: 0 },
    ]);
  });

  it("is found where an answer made elsewhere is turned round", () => {
    const answers = `const isRunning = (json: string) => withoutWord(readVerification(json), "running")?.status === "in_progress";
      const HELD_SQL = storedEntriesSql("a.b", CELL);`;
    const reversed = (code: string) => scan(`${answers}\nfunction asks(rows: Row[]) { return ${code}; }`).at(-1);
    for (const code of [
      "!isRunning(rows[0].json)",
      "rows.every((row) => isRunning(row.json))",
      "`SELECT 1 WHERE NOT ${HELD_SQL}`",
      "`SELECT 1 WHERE NOT EXISTS (SELECT 1 FROM json_each(${HELD_SQL}))`",
    ])
      expect(reversed(code), code).toEqual({ place: "one.ts asks", asked: 0, reversed: 1 });
    expect(reversed("isRunning(rows[0].json)")?.place).not.toBe("one.ts asks");
  });
});
