import { describe, expect, it } from "vitest";
import {
  AGENT_ANSWER_CHARACTERS,
  ANSWER_FRAME_LIMIT,
  KEYSET_CURSOR_SHAPES,
  addedLength,
  answerFrameLength,
  fitAnswer,
  widestCompleteness,
} from "../../packages/core/src/index.js";
import { randomFrom } from "../helpers/random-text.js";

// `fitAnswer`: with F = min(w, H) reserved for the widest frame w, an answer a <= w with rows of B - F - added is sent
// in at most B, and only the frame's widest texts pay for it.

type Json = Record<string, unknown>;
const width = (value: unknown): number => JSON.stringify(value).length;
const ID = "0f0f0f0f-0000-4000-8000-0123456789ab";
const TIME = "2026-01-02T03:04:05.678Z";
const PLACES = ["name", "warnings", "deep"] as const;

/** A frame with `texts` at different depths, beside the longest cursor any list writes. */
function frame(texts: readonly string[]): Json & { items: unknown[] } {
  const at = (place: (typeof PLACES)[number]) => texts[PLACES.indexOf(place)];
  const widest = Object.values(KEYSET_CURSOR_SHAPES)
    .map((shape) => widestCompleteness(shape))
    .reduce((wider, next) => (width(next) > width(wider) ? next : wider));
  return {
    outcome: "synthetic",
    project: { id: ID, name: at("name") ?? "Synthetic", status: "tracked", updatedAt: TIME },
    items: [],
    completeness: widest,
    ...(at("warnings") === undefined ? {} : { warnings: ["short", at("warnings")] }),
    ...(at("deep") === undefined ? {} : { matches: [{ id: ID, more: { text: at("deep") } }] }),
  };
}

describe("an answer whose frame is too wide", () => {
  it.each([1, 2, 3])("keeps its cursor, ids, times and states with %i texts of any length", (count) => {
    const random = randomFrom(count);
    for (let round = 0; round < 60; round += 1) {
      const filler = ["w", "\u0001", "字", "😀"][random(4)]!;
      const widest = frame(Array.from({ length: count }, () => filler.repeat(30_000 / filler.length)));
      const added = random(2) * random(400);
      const room = AGENT_ANSWER_CHARACTERS - answerFrameLength(widest) - added;
      expect(room).toBeGreaterThanOrEqual(ANSWER_FRAME_LIMIT - added);
      // As many rows as the budget lets a page take: each weighs its length and a separator.
      const items: string[] = [];
      for (let left = room; left > 3;) {
        const units = Math.min(left - 3, random(3_000));
        items.push("r".repeat(units));
        left -= units + 3;
      }
      const answer: Json & { items: unknown[] } = { ...widest, items };
      const sent = fitAnswer(answer, ["items"], added);
      expect(width(sent) + added).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(sent.items).toBe(items);
      expect(sent.completeness).toEqual(widest.completeness);
      expect(sent).toMatchObject({
        outcome: "synthetic",
        project: { id: ID, status: "tracked", updatedAt: TIME },
        textTruncated: true,
      });
      if (count > 1) expect((sent.warnings as string[])[0]).toBe("short");
      if (count > 2) expect((sent.matches as Json[])[0]!.id).toBe(ID);
      // The room is used: a common width one wider for each cut text would not fit.
      const [alone] = [fitAnswer(widest, ["items"], added)];
      expect(width(alone) + added).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(width(alone) + added).toBeGreaterThan(AGENT_ANSWER_CHARACTERS - 12 * (count + 1));
    }
  });

  it("is returned itself up to B, and cut one character later", () => {
    const base = { ...frame([]), text: "" };
    const text = "w".repeat(AGENT_ANSWER_CHARACTERS - width(base) - 10);
    const whole = { ...base, text };
    expect(fitAnswer(whole, ["items"], 10)).toBe(whole);
    const cut = fitAnswer(whole, ["items"], 11);
    expect(cut).toMatchObject({ textTruncated: true });
    expect(width(cut) + 11).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
  });
});

describe("the width reserved for a frame", () => {
  it("is its length, at most half an answer", () => {
    const small = frame(["w".repeat(500)]);
    expect(answerFrameLength(small)).toBe(width(small) - 1);
    expect(answerFrameLength(frame(["w".repeat(30_000)]))).toBe(ANSWER_FRAME_LIMIT - 1);
  });

  it("counts what is appended to it exactly", () => {
    const server = { restartRequired: false, message: "字" };
    const small = frame([]);
    expect(width({ ...small, server })).toBe(width(small) + addedLength({ server }));
  });
});
