// A piece of a stored text, pasted into the search of any list, finds the record it is from (#659).
import { afterEach, describe, expect, it } from "vitest";
import { randomFrom } from "../helpers/random-text.js";
import { holdsEvery, searchedLists } from "../helpers/searched-lists.js";

let world: ReturnType<typeof searchedLists> | undefined;
afterEach(() => {
  world?.close();
  world = undefined;
});

const TEXTS = [
  "Исправить Überlauf ÄNDERUNG",
  "ΟΔΟΣΑ ΔΡΟΜΟΣ",
  "οδος δρόμος",
  "İstanbul STRAẞE",
  "MiXeD Ascii",
  "閘門２號（二）",
  "閘門2號(二)",
  "Ｋ－１　ＧＡＴＥ",
];
/** No word is one a random id can hold, as `a-1` is: the evidence of an event is found by its id too. */
const WORDS = [
  ...["Исправить", "исправить", "ÄNDERUNG", "Überlauf", "überlauf", "uberlauf"],
  ...["ΟΔΟΣ", "οδος", "οδοσα", "ΔΡΟΜΟΣ", "Σ", "ς"],
  ...["İstanbul", "i\u0307stanbul", "istanbul", "straße", "STRASSE", "mixed", "MIXED"],
  ...["閘門2號", "閘門２號", "(二)", "（二）", "k-1", "Ｋ－１", "gate"],
];

describe("a word with letters of any case and width", () => {
  it.each(["the index of the works' texts", "the texts themselves"])(
    "is found in every list where it stands, by %s",
    (by) => {
      world = searchedLists(TEXTS);
      if (by.startsWith("the index")) world.build();
      for (const word of WORDS) {
        const wanted = TEXTS.filter((text) => holdsEvery(text, [word])).sort();
        const found = world.find(word);
        expect(found, word).toEqual(Object.fromEntries(Object.keys(found).map((place) => [place, wanted])));
      }
    },
  );
});

/** Whether a piece holds a character a search looks for: one that is no space or quote, of either width. */
const asksForSomething = (piece: string): boolean => /[^\s"＂]/.test(piece);

/** Every piece of `text` a search looks for something of. */
function piecesOf(text: string): string[] {
  const pieces = new Set<string>();
  for (let from = 0; from < text.length; from += 1)
    for (let to = from + 1; to <= text.length; to += 1) pieces.add(text.slice(from, to));
  return [...pieces].filter(asksForSomething);
}

describe("a word that is part of how a list of values is stored", () => {
  // A backslash in appliesTo is stored as a slash, so it is asked of the other two.
  it.each([
    ["\\new", "C:\\new\\a", ["knowledge tag", "knowledge reference"]],
    [",", "a,[b", ["knowledge tag", "knowledge reference", "knowledge appliesTo"]],
    ["[", "a,[b", ["knowledge tag", "knowledge reference", "knowledge appliesTo"]],
  ])("finds, for %j, only where a value holds it", (word, holder, places) => {
    world = searchedLists(["plain", holder], "knowledge ");
    expect(world.find(word)).toMatchObject(Object.fromEntries(places.map((place) => [place, [holder]])));
  });
});

describe("a piece of a stored text", () => {
  it.each([
    [true, 'id="a b" "Σ c"d "'],
    [false, 'id="a b" "Σ c"d "'],
    [true, 'id＝＂ａ　b＂ "Σ c＂d ＂'],
    [false, 'id＝＂ａ　b＂ "Σ c＂d ＂'],
  ])("finds the text in every list, whatever quotes it holds (index built: %s): %s", (built, text) => {
    world = searchedLists([text]);
    if (built) world.build();
    const missed = piecesOf(text).flatMap((piece) =>
      Object.entries(world!.find(piece))
        .filter(([, found]) => found.length === 0)
        .map(([place]) => `${place}: ${piece}`),
    );
    expect(missed).toEqual([]);
  });
});

it("finds in every list a text that holds each word, wherever it stands", () => {
  const texts = ["north gate repair", "north door"];
  world = searchedLists(texts);
  for (const [q, words] of [
    ["REPAIR north", ["repair", "north"]],
    ['"gate rep" north', ["gate rep", "north"]],
    ['"north repair"', ["north repair"]],
    ["door gate", ["door", "gate"]],
  ] as const) {
    const wanted = texts.filter((text) => holdsEvery(text, words)).sort();
    const found = world.find(q);
    expect(found, q).toEqual(Object.fromEntries(Object.keys(found).map((place) => [place, wanted])));
  }
});

describe("random texts of letters whose case or width has rules of its own", () => {
  /** Wide characters that become a quote, a mark of a stored list, a backslash, a space and a letter; and some plain ones. */
  const WIDE = [..."＂，［＼　２Ｚ", ",", "2"];
  const LETTERS = [..."ΣσςΑάΟИйЖÄßẞüİıIiaZ", "i\u0307", '"', '"', " ", " ", " ", ...WIDE];

  it.each([1, 2, 3, 4])("are found by any piece of them, and by no other word (seed %i)", (seed) => {
    const next = randomFrom(seed);
    const pick = () => LETTERS[next(LETTERS.length)]!;
    const texts = Array.from({ length: 8 }, () =>
      `${Array.from({ length: 24 }, pick).join("").replace(/ +/g, " ")}`.trim(),
    );
    world = searchedLists(texts);
    for (const built of [false, true]) {
      if (built) world.build();
      for (let asked = 0; asked < 40; asked += 1) {
        const source = texts[next(texts.length)]!;
        const from = next(source.length);
        const piece = source.slice(from, from + 1 + next(8));
        if (!asksForSomething(piece)) continue;
        const found = Object.entries(world.find(piece));
        const label = JSON.stringify({ source, piece, built });
        expect(
          found.filter(([, held]) => !held.includes(source)).map(([place]) => place),
          label,
        ).toEqual([]);
        const words = piece.trim().split(/[ \u3000]+/);
        // The product adds texts of its own to a record, in English: a word of plain letters may be found in those.
        if (/["＂]/.test(piece) || words.some((word) => /^[aizＺ,，2２]+$/i.test(word))) continue;
        const wanted = texts.filter((text) => holdsEvery(text, words)).sort();
        expect(
          found.filter(([, held]) => held.join("\n") !== wanted.join("\n")),
          label,
        ).toEqual([]);
      }
    }
  });
});
