// Every place that decides by whether a stored text can be read, with the side it takes there. The program finds the
// places; `stored-decisions.jsonl` says the rest. A new one, and one turned round that took no side, is red.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { describe, expect, it } from "vitest";
import { packageProgram } from "../helpers/response-lists.js";
import { decidingSources, scanDecisions } from "../helpers/stored-decision-scan.js";
import { scanTaken, scanUses } from "../helpers/stored-read-flow.js";
import { useTrees } from "../helpers/stored-read-scan.js";
import { sharedApart, STORED_READS } from "../helpers/stored-reads.js";

const ROOT = fileURLToPath(new URL("../../", import.meta.url));
/** One program, whose trees every scan here walks. */
const STORAGE = packageProgram(ROOT, "packages/storage");

interface Ruling {
  readonly place: string;
  readonly asked: number;
  readonly reversed: number;
  /** How often it uses a function whose answer no longer tells "nobody can read it" from "none". */
  readonly taken: number;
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

type Counts = Pick<Ruling, "place" | "asked" | "reversed" | "taken">;

const countsOf = (places: readonly Counts[]) =>
  Object.fromEntries(places.map(({ place, asked, reversed, taken }) => [place, { asked, reversed, taken }]));

/** Every place: one that asks itself, and one that gives or takes an answer which hides what nobody can read. */
function everyPlace(): Counts[] {
  const leavesOpen = new Set(LISTED.filter(({ ruling }) => ruling === "reader").map(({ place }) => place));
  const sources = decidingSources(ROOT);
  useTrees(STORAGE, ROOT, sources);
  const found = new Map<string, Counts>(scanDecisions(sources).map((each) => [each.place, { ...each, taken: 0 }]));
  for (const { place, taken } of scanTaken(STORAGE, leavesOpen))
    found.set(place, { place, asked: 0, reversed: 0, ...found.get(place), taken });
  return [...found.values()];
}

/** The places of one small file of the storage, by the types the compiler gives it. */
function takenIn(text: string, leavesOpen: readonly string[] = []) {
  const name = "/packages/storage/src/one.ts";
  const options: ts.CompilerOptions = { strict: true, noLib: true, target: ts.ScriptTarget.ESNext };
  const host: ts.CompilerHost = {
    ...ts.createCompilerHost(options),
    getSourceFile: (file) =>
      file === name ? ts.createSourceFile(file, text, ts.ScriptTarget.ESNext, true) : undefined,
  };
  return scanTaken(ts.createProgram([name], options, host), new Set(leavesOpen));
}

const scan = (text: string, file = "packages/storage/src/one.ts") =>
  scanDecisions([{ file, text }]).map(({ place, asked, reversed }) => ({ place, asked, reversed }));

describe("every decision made by whether a stored text can be read", () => {
  it("is listed, as often as it is made, and nothing else is", () => {
    const found = everyPlace();
    expect(found.length).toBeGreaterThan(500);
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

  it("is found at whoever takes an answer that hides what nobody can read", () => {
    const text = `interface Array<T> { length: number; [index: number]: T }
      declare function decode(text: string): { kind: "value"; value: string[] } | { kind: "unreadable" };
      function listOf(text: string) { const read = decode(text); return read.kind === "value" ? read.value : []; }
      function told(text: string) { const read = decode(text); return read.kind === "value" ? read.value : "unreadable"; }
      function citesNone(text: string) { return listOf(text).length === 0; }
      function settle(text: string) { if (citesNone(text)) return 1; return 0; }
      function shows(text: string) { return told(text); }`;
    const listOf = { place: "one.ts listOf", taken: 0, from: [] };
    const citesNone = { place: "one.ts citesNone", taken: 1, from: ["one.ts listOf"] };
    expect(takenIn(text)).toEqual([listOf, citesNone]);
    // One that leaves the side to whoever asks it puts those on the list.
    const settle = { place: "one.ts settle", taken: 1, from: ["one.ts citesNone"] };
    expect(takenIn(text, ["one.ts citesNone"])).toEqual([listOf, citesNone, settle]);
  });

  it("is found at whoever is given a basis of which only a part is known, and does not hand that on", () => {
    const text = `interface Array<T> { length: number; [index: number]: T }
      interface Basis { files: string[]; w?: number; unknown?: true }
      interface Row { files: string[]; unreadable?: string[] }
      function without(basis: Basis): Basis { return { ...basis, files: [] }; }
      function revision(basis: Basis | undefined) { return basis?.w ?? 1; }
      function moves(basis: Basis) { return without(basis).files; }
      function isBare({ files }: Row) { return files.length === 0; }
      function firstOf({ files }: Row) { return files[0]; }`;
    expect(takenIn(text)).toEqual([
      { place: "one.ts revision", taken: 1, from: ["one.ts revision"] },
      { place: "one.ts moves", taken: 2, from: ["one.ts moves", "one.ts without"] },
      { place: "one.ts isBare", taken: 1, from: ["one.ts isBare"] },
    ]);
    expect(scan("function one(now: Basis) { return now.unknown ? 1 : 2; }")).toEqual([
      { place: "one.ts one", asked: 1, reversed: 0 },
    ]);
  });
});

describe("the evidence of the reads register", () => {
  it("is shared only by places tied to each other by what uses what", () => {
    expect(sharedApart(STORED_READS, scanUses(STORAGE))).toEqual([]);
  });
});
