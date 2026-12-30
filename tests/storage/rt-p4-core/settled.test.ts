// When the first codes only one copy has may be passed over: the rule of 7414706e, the one proposed for seed 20993,
// and the one the product has now, which loses nothing here.
import { describe, expect, it } from "vitest";
import { playSettled, tellSettled, walkSettled, type Rule, type Start } from "./settled.js";

const BEFORE: Rule = "a first code";
const PROPOSED: Rule = "a code or an author";
const EACH_ALONE: Rule = "a first code, unless each has one alone";
const ONE_OLD: Start = { old: "A", apart: false, masks: false };
const APART: Start = { old: "", apart: true, masks: false };
const TIMES = Number(process.env.RT_SETTLED ?? 24_000);

/** The histories of `seven.test.ts`, each as one row. */
const TAKEN_BACK = ["A same", "B same", "A>B", "A back", "A>C", "B>C"];
const SEED_23722 = ["A edit", "C same", "C>B", "A>B 取檔案", "A same", "A>C 留本機", "B>C 取檔案", "A>C"];
const HARMLESS: ReadonlyArray<readonly [number, Start, readonly string[]]> = [
  [17825, APART, ["B back", "B>A 只新增", "B edit", "B>A", "C>A 留本機"]],
  [2790, APART, ["B back", "B>A", "B edit", "B>A 取檔案", "A>C"]],
  [19191, ONE_OLD, ["B same", "A same", "B>C", "A>C 只新增", "B back", "B>C 留本機", "A>C 只新增"]],
];
/** B took A's words and hid them, so nothing says it knew them; A then wrote others, which C had too. */
const HIDDEN = ["C same", "C>B", "A edit", "A>B 取檔案", "B hide", "A same", "A>C", "C>B"];

describe("no edit goes without a question", () => {
  it("H: but some did by the rule of 7414706e, within 5 steps", () => {
    expect(walkSettled(BEFORE, [ONE_OLD, APART], ["edit", "back"], 5).lost).toBeGreaterThan(0);
    for (const told of [TAKEN_BACK, SEED_23722]) expect(tellSettled(BEFORE, ONE_OLD, told).lost).toBeGreaterThan(0);
  });
  it("where the other codes count again once each copy has one alone", () => {
    expect(walkSettled(EACH_ALONE, [ONE_OLD, APART], ["edit", "back"], 5).lost).toBe(0);
    expect(playSettled(EACH_ALONE, 1, TIMES, 14).lost).toBe(0);
    for (const told of [TAKEN_BACK, SEED_23722]) expect(tellSettled(EACH_ALONE, ONE_OLD, told).lost).toBe(0);
  });
  it.each(HARMLESS)("seed %i loses nothing under any rule", (_seed, start, told) => {
    for (const rule of [BEFORE, PROPOSED, EACH_ALONE]) expect(tellSettled(rule, start, told).lost).toBe(0);
  });
  it("is what this walk can tell: a rule that never compares them is caught", () => {
    expect(walkSettled("everything", [ONE_OLD], ["edit", "back"], 3).lost).toBeGreaterThan(0);
  });
});

describe("an author in common settles the first codes too", () => {
  it("comes to rest where words are masked, which it did not before", () => {
    const [before, proposed] = [BEFORE, PROPOSED].map((rule) => playSettled(rule, 1, TIMES, 14));
    expect(before!.unsettled).toBeGreaterThan(0);
    expect(proposed!.unsettled).toBe(0);
  });
  it("but loses an edit that is asked about without it", () => {
    expect(tellSettled(BEFORE, ONE_OLD, HIDDEN).lost).toBe(0);
    expect(tellSettled(PROPOSED, ONE_OLD, HIDDEN).lost).toBe(1);
  });
});

describe("the rule that counts them again once each copy has one alone", () => {
  const MASKED: Start[] = ["A", "AB", ""].map((old) => ({ old, apart: false, masks: true }));
  it("loses nothing where a computer masks what it reads", () => {
    for (const kinds of [
      ["edit", "back", "secret"],
      ["back", "secret", "hide"],
    ])
      expect(walkSettled(EACH_ALONE, MASKED, kinds, 4).lost).toBe(0);
    expect(playSettled(EACH_ALONE, 500_001, TIMES, 14, true).lost).toBe(0);
    expect(playSettled(BEFORE, 500_001, TIMES, 14, true).lost).toBeGreaterThan(0);
  });
  it("passes over no edit of 1.8, undone or not", () => {
    expect(playSettled(EACH_ALONE, 1, TIMES, 14).counted).toBe(0);
  });
});

// `first-codes.mjs` calls an edit lost only where it is a net change since what both knew last.
describe("a check that looks for net changes only", () => {
  const PLANTED: Rule = "each alone, and an undone change gives way";
  it("nor, with every edit of 1.8 looked at, the loss of seed 23722: a choice taken back over the one that then won", () => {
    expect(tellSettled(BEFORE, ONE_OLD, SEED_23722)).toMatchObject({ asked: 1, lost: 1, net: 0, counted: 0 });
    expect(tellSettled(EACH_ALONE, ONE_OLD, SEED_23722)).toMatchObject({ asked: 2, lost: 0 });
  });
  it("does not see that a change undone at 1.8 goes without the question it has now", () => {
    const told = ["B edit", "A edit", "B back", "B>A"];
    const start: Start = { old: "", apart: false, masks: false };
    expect(tellSettled(EACH_ALONE, start, told)).toMatchObject({ asked: 1, counted: 0 });
    expect(tellSettled(PLANTED, start, told)).toMatchObject({ asked: 0, net: 0, counted: 1 });
  });
});
