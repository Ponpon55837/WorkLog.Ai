/*
 * What a store answer says cannot be read has to be in what leaves the process. For an answer A of the store and the
 * answer S that is sent of it, by a receipt of MCP or a route of REST:
 *
 *   words(S) ⊇ words(A) \ LEFT_OUT,   words = the columns named by `unreadable`, the keys `…Unreadable`, the codes
 *                                     `…_unreadable`, `unconfirmed`, the keys `notice` and `partial`, and a verification
 *                                     whose state is `unreadable`, the same word as its name under `unreadable`
 *
 * The store is watched from outside: each call the server makes of it is noted with what it returned.
 */
import { expect, it, afterAll, beforeAll } from "vitest";
import type { WorkIntelligenceStore } from "@work-intelligence/storage";
import { DamagedWorlds, damageCell, jsonColumns } from "./damaged-cell.js";
import type { Call, WriteEntry } from "./write-world.js";

/** The words of an answer that say something of it cannot be read. */
export function wordsOf(answer: unknown): ReadonlySet<string> {
  const words = new Set<string>();
  const walk = (value: unknown, key: string): void => {
    if (typeof value === "string" && /_unreadable$|^unconfirmed$/u.test(value)) words.add(value);
    if (value === "unreadable" && /^(?:v|latestV)erification(?:Status)?$/u.test(key))
      words.add("unreadable verification");
    if (typeof value !== "object" || value === null) {
      if (/unreadable|^partial$|^notice$/iu.test(key) && Boolean(value)) words.add(key);
      return;
    }
    // A receipt groups what it lists by its code.
    if (key.endsWith("_unreadable")) words.add(key);
    if (key === "unreadable" && Array.isArray(value)) for (const name of value) words.add(`unreadable ${String(name)}`);
    else for (const [name, each] of Object.entries(value)) walk(each, Array.isArray(value) ? "" : name);
  };
  walk(answer, "");
  return words;
}

/** The store, with what each call from outside returned. */
export function watched(store: WorkIntelligenceStore): { store: WorkIntelligenceStore; answers: unknown[] } {
  const answers: unknown[] = [];
  const proxy = new Proxy(store, {
    get(target, name) {
      const member: unknown = Reflect.get(target, name, target);
      if (typeof member !== "function") return member;
      return (...given: unknown[]) => {
        const answer: unknown = Reflect.apply(member, target, given);
        answers.push(answer);
        return answer;
      };
    },
  });
  return { store: proxy, answers };
}

/** A word that an answer sent to some entries rightly lacks, and why. */
export interface LeftOut {
  readonly entries: RegExp;
  readonly words: readonly string[];
  readonly why: string;
}

/** One test for each entry: every column it touches is damaged in two rows, and no word is lost on the way out. */
export function keepsEveryWord(
  entries: Readonly<Record<string, WriteEntry>>,
  callOf: (name: string) => Call,
  leftOut: readonly LeftOut[],
): void {
  const unused = new Set(leftOut.flatMap(({ words }, at) => words.map((word) => `${at} ${word}`)));
  const isLeftOut = (entry: string, word: string): boolean => {
    const at = leftOut.findIndex((each) => each.entries.test(entry) && each.words.includes(word));
    unused.delete(`${at} ${word}`);
    return at >= 0;
  };
  let worlds: DamagedWorlds;
  beforeAll(() => {
    worlds = new DamagedWorlds();
  });
  afterAll(() => worlds.close());

  it.for(Object.entries(entries))("%s", { timeout: 600_000 }, async ([name, entry]) => {
    const { reads, writes } = await worlds.touchedBy(entry, callOf(name));
    const columns = jsonColumns(worlds.open().user.databaseHandle).filter(
      (each) => reads.has(each) || writes.has(each),
    );
    const lost = new Set<string>();
    for (const column of columns)
      for (const row of ["first", "last"] as const) {
        const w = worlds.open(entry);
        if (!damageCell(w.user.databaseHandle, column, "not JSON", row)) continue;
        const { store, answers } = watched(w.store);
        const { body } = await callOf(name)({ ...w, store }, entry);
        const sent = wordsOf(body);
        const said = answers.flatMap((answer) => [...wordsOf(answer)]);
        for (const word of said) if (!sent.has(word) && !isLeftOut(name, word)) lost.add(`${word} (${column})`);
      }
    expect([...lost]).toEqual([]);
  });

  it("leaves out no more than is listed", () => {
    expect([...unused]).toEqual([]);
  });
}
