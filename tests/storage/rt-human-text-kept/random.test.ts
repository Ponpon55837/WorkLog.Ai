// RT_SEGMENTS and RT_FROM choose how many sequences and from which seed; each seed is one sequence.
import { afterAll, afterEach, beforeEach, expect, it, vi } from "vitest";
import { cleanup } from "../rt-p4-core/world.js";
import { KNOWN, pairOf, Play, type Wrong } from "./play.js";

const SEGMENTS = Number(process.env.RT_SEGMENTS ?? 40);
const FROM = Number(process.env.RT_FROM ?? 1);
const STEPS = Number(process.env.RT_STEPS ?? 14);
/** Segments a pair of databases holds, each in a project of its own. */
const PER_PAIR = 20;

let now = 0;
beforeEach(() => {
  now = Date.UTC(2030, 0, 1);
  vi.useFakeTimers({ toFake: ["Date"], now });
});
afterEach(() => void vi.useRealTimers());
afterAll(cleanup);

it("keeps a person's words, and says what is so, through every sequence", () => {
  const wrongs: Wrong[] = [];
  const seen: Record<string, number> = {};
  let pcs = pairOf();
  for (let at = 0; at < SEGMENTS; at += 1) {
    if (at > 0 && at % PER_PAIR === 0) {
      for (const { store } of pcs) store.close();
      pcs = pairOf();
    }
    const play = new Play(pcs, FROM + at, (ms) => void vi.setSystemTime((now += ms)));
    play.run(STEPS);
    wrongs.push(...play.wrongs);
    for (const [name, count] of Object.entries(play.seen)) seen[name] = (seen[name] ?? 0) + count;
  }
  const kinds = [...new Set(wrongs.map(({ kind }) => kind))];
  const told = kinds.map((kind) => {
    const texts = wrongs.filter((wrong) => wrong.kind === kind).map(({ text }) => text);
    texts.sort((left, right) => left.length - right.length);
    return `${kind} ×${texts.length}: ${texts[0]}`;
  });
  console.log(`${SEGMENTS} sequences from ${FROM}: ${JSON.stringify(seen)} ${told.join("\n")}`);
  expect(told.filter((text) => !text.startsWith(KNOWN))).toEqual([]);
}, 3_000_000);
