// The model of `settled.ts` and the product, letter by letter; and what is asked again once a question was answered.
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  drawLetter,
  drawStart,
  lettersOf,
  randomOf,
  spell,
  spellStart,
  tellSettled,
  type Letter,
  type Rule,
  type Start,
} from "./settled.js";
import { Replay } from "./settled-product.js";
import { cleanup } from "./world.js";

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) }));
afterAll(() => {
  vi.useRealTimers();
  cleanup();
});

/** How many histories the product plays of each kind, from which seed the model draws them. */
const TIMES = Number(process.env.RT_REPLAY ?? 12);
const FROM = Number(process.env.RT_FROM ?? 1);
const TABLES = ["knowledge", "sessions"] as const;
const NOW: Rule = "a first code, unless each has one alone";
const OTHERS: readonly Rule[] = ["a first code", "nothing"];

interface History {
  seed: number;
  start: Start;
  letters: Letter[];
}
/** The first `TIMES` histories of 14 letters that `wanted` lets through. */
function drawn(masks: boolean, wanted: (history: History) => boolean = () => true): History[] {
  const found: History[] = [];
  for (let seed = FROM; found.length < TIMES; seed += 1) {
    const r = randomOf(seed);
    const start = drawStart(r, masks);
    const history = { seed, start, letters: Array.from({ length: 14 }, () => drawLetter(r)) };
    if (wanted(history)) found.push(history);
  }
  return found;
}
function partings(replay: Replay, histories: readonly History[]) {
  const parted: string[] = [];
  let asked = 0;
  for (const { seed, start, letters } of histories) {
    const played = replay.play(start, letters);
    asked += played.asked;
    if (!played.parted) continue;
    const told = letters.slice(0, Number.parseInt(played.parted, 10)).map(spell).join("，");
    parted.push(`${seed} ${spellStart(start)} ${told} => ${played.parted}`);
  }
  return { parted, asked };
}

describe.each(TABLES)("%s in the product goes as the model says", (table) => {
  it.each([false, true])("in histories drawn at random (a computer that masks: %s)", (masks) => {
    const { parted, asked } = partings(new Replay(table), drawn(masks));
    expect(parted).toEqual([]);
    expect(asked).toBeGreaterThan(0);
  });

  /** Those in which this rule asks where another does not, or the other way round. */
  it.each(OTHERS)("in the histories that tell it from the rule: %s", (other) => {
    const parts = ({ start, letters }: History) => {
      const [now, instead] = [NOW, other].map((rule) => tellSettled(rule, start, letters));
      return now!.asked !== instead!.asked || now!.lost !== instead!.lost;
    };
    const { parted, asked } = partings(new Replay(table), drawn(true, parts));
    expect(parted).toEqual([]);
    expect(asked).toBeGreaterThan(0);
  });
});

describe("the two shortest histories the rule before lost a change of", () => {
  const ONE_OLD: Start = { old: "A", apart: false, masks: false };
  /** Without the last import, A's file to C, which comes in either order here. */
  const TAKEN_BACK = ["A same", "B same", "A>B", "A back"];
  const SEED_23722 = ["A edit", "C same", "C>B", "A>B 取檔案", "A same"];
  const cases = [TAKEN_BACK, SEED_23722].flatMap((told) =>
    (
      [
        ["A>C", "B>C"],
        ["B>C", "A>C"],
      ] as const
    ).flatMap((order) =>
      (["留本機", "取檔案"] as const).flatMap((how) =>
        [false, true].map((masks) => ({ of: told === TAKEN_BACK ? "void" : "23722", told, order, how, masks })),
      ),
    ),
  );
  it.each(cases)("$of, $order, $how, C masks: $masks: asks, and never again once answered", (one) => {
    const { told, order, how, masks } = one;
    const start = { ...ONE_OLD, masks };
    const answered = [...told, ...order.map((each) => `${each} ${how}`)];
    const again = [...order, ...order, ...[...order].reverse(), "A upgrade", "C>A", "C>B", "A>C", "B>C", "A>B", "B>A"];
    const [first, all] = [answered, [...answered, ...again]].map((each) => tellSettled(NOW, start, each));
    expect(first!.lost).toBe(0);
    expect(first!.asked).toBeGreaterThan(0);
    for (const table of TABLES) {
      const played = new Replay(table).play(start, lettersOf([...answered, ...again]));
      expect(played.parted).toBeUndefined();
      expect(played.asked).toBe(first!.asked);
    }
    expect(all!.asked).toBe(first!.asked);
  });
});
