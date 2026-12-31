import { describe, expect, it } from "vitest";
import { textDifference, type TextDifference } from "../../../apps/web/src/utils/text-difference.js";

type Pieces = TextDifference["local"];

const marked = (pieces: Pieces) => pieces.filter(({ differs }) => differs).map(({ text }) => text);
const wordsOf = (text: string) =>
  Array.from(new Intl.Segmenter("zh", { granularity: "word" }).segment(text), ({ segment }) => segment);

/** Length of the longest common subsequence by the quadratic table, the reference the shortest edit is held to. */
function commonLength(a: readonly string[], b: readonly string[]): number {
  let row = new Array<number>(b.length + 1).fill(0);
  for (const word of a) {
    const next = [0];
    b.forEach((other, j) => next.push(word === other ? row[j]! + 1 : Math.max(row[j + 1]!, next[j]!)));
    row = next;
  }
  return row[b.length]!;
}

function checked(local: string, file: string) {
  const difference = textDifference(local, file);
  const same = (["local", "file"] as const).map((side) => {
    const text = side === "local" ? local : file;
    const pieces = difference[side];
    expect(difference.before + pieces.map((piece) => piece.text).join("") + difference.after).toBe(text);
    return [
      difference.before,
      ...pieces.filter(({ differs }) => !differs).map((piece) => piece.text),
      difference.after,
    ].join("");
  });
  expect(same[0]).toBe(same[1]);
  return difference;
}

/** How many of `text`'s own words lie in no marked piece; every piece ends where a word ends. */
function unmarkedCount(text: string, before: string, pieces: Pieces): number {
  let at = before.length;
  const spans = pieces.map(({ text: piece, differs }) => ({ from: at, to: (at += piece.length), differs }));
  let offset = 0;
  return wordsOf(text).filter((word) => {
    const from = offset;
    offset += word.length;
    return !spans.some((span) => span.differs && from >= span.from && from < span.to);
  }).length;
}

const ALPHABET = [
  "the",
  "pump",
  " ",
  "  ",
  "\n",
  "，",
  "。",
  ".",
  ",",
  "驗證碼",
  "鎖住",
  "帳號",
  "三次",
  "10",
  "30",
  "😀",
  "👩‍👩‍👧",
  "é",
  "a",
  "-",
];

function randomTexts(seed: number) {
  let state = seed;
  const below = (n: number) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state % n;
  };
  const text = (length: number) => Array.from({ length }, () => ALPHABET[below(ALPHABET.length)]!).join("");
  const local = text(below(25));
  const kind = below(5);
  if (kind === 0) return [local, ""];
  if (kind === 1) return ["", local];
  if (kind === 2) return [local, text(below(25))];
  const parts = wordsOf(local);
  const at = below(parts.length + 1);
  parts.splice(at, below(3), text(below(4)));
  return [local, parts.join("")];
}

describe("textDifference", () => {
  it.each([
    ["", "", [[], []]],
    ["same", "same", [[], []]],
    ["", "new", [[], ["new"]]],
    ["驗證碼 10 分鐘內有效", "驗證碼 30 分鐘內有效", [["10"], ["30"]]],
    ["鎖住帳號。", "鎖住帳號，並寄信通知。", [[], ["，並寄信通知"]]],
    ["one two three", "one 2 three", [["two"], ["2"]]],
    ["a b", "a  b", [[" "], ["  "]]],
    ["x 😀 y", "x 😁 y", [["😀"], ["😁"]]],
    [
      "alpha beta",
      "gamma delta",
      [
        ["alpha", "beta"],
        ["gamma", "delta"],
      ],
    ],
  ])("marks the words that differ in %j and %j", (local, file, [ofLocal, ofFile]) => {
    const difference = checked(local, file);
    expect([marked(difference.local), marked(difference.file)]).toEqual([ofLocal, ofFile]);
  });

  it("marks exactly a shortest edit on 6,000 random pairs", () => {
    for (let seed = 1; seed <= 6_000; seed += 1) {
      const [local, file] = randomTexts(seed) as [string, string];
      const difference = checked(local, file);
      const shared = commonLength(wordsOf(local), wordsOf(file));
      expect(unmarkedCount(local, difference.before, difference.local), `seed ${seed}`).toBe(shared);
      expect(unmarkedCount(file, difference.before, difference.file), `seed ${seed}`).toBe(shared);
    }
  });

  it("marks the whole stretch between the common ends past the limit", () => {
    const side = (name: string) => `head ${Array.from({ length: 3_000 }, (_, i) => `${name}${i} same`).join(" ")} tail`;
    const difference = checked(side("l"), side("f"));
    expect(difference.local).toHaveLength(1);
    expect(difference.local[0]!.differs).toBe(true);
    expect([difference.before, difference.after]).toEqual(["head ", " same tail"]);
  });

  // 50,000 words a side leave 200 edits: MAX_STEPS / (N + M).
  it.each([
    [99, false],
    [101, true],
  ])("searches longer texts less far: %i words replaced", (replaced, whole) => {
    const words = Array.from({ length: 50_000 }, () => "。");
    // Spread from the first word to the last, so that no common end is left to set aside.
    const at = new Set([words.length - 1, ...Array.from({ length: replaced - 1 }, (_, index) => index * 495)]);
    const file = words.map((word, index) => (at.has(index) ? "，" : word));
    const difference = checked(words.join(""), file.join(""));
    expect(difference.local.length === 1).toBe(whole);
  });

  it.each([
    ["ideographs", (i: number, side: number) => String.fromCharCode(0x4e00 + ((i * 7 + side * 1_500) % 3_000))],
    ["punctuation", (i: number, side: number) => (i % 2 ? "。" : side ? "，" : "、")],
    ["words", (i: number, side: number) => "lf"[side]! + (i % 10) + " "],
  ])("marks the whole stretch of two texts of 20,000 characters that differ everywhere: %s", (_, at) => {
    const [local, file] = [0, 1].map((side) =>
      Array.from({ length: 20_000 }, (_, i) => at(i, side))
        .join("")
        .slice(0, 20_000),
    );
    const difference = checked(local!, file!);
    for (const pieces of [difference.local, difference.file]) {
      expect(pieces.map(({ differs }) => differs)).toEqual([true]);
    }
  });
});
