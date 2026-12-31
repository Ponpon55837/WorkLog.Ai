// A piece of a stored text, pasted into the search of any list, finds the record it is from (#659).
import { afterEach, describe, expect, it } from "vitest";
import { holdsEvery, searchedLists } from "../helpers/searched-lists.js";

let world: ReturnType<typeof searchedLists> | undefined;
afterEach(() => {
  world?.close();
  world = undefined;
});

const TEXTS = ["Исправить Überlauf ÄNDERUNG", "ΟΔΟΣΑ ΔΡΟΜΟΣ", "οδος δρόμος", "İstanbul STRAẞE", "MiXeD Ascii"];
const WORDS = [
  ...["Исправить", "исправить", "ÄNDERUNG", "Überlauf", "überlauf", "uberlauf"],
  ...["ΟΔΟΣ", "οδος", "οδοσα", "ΔΡΟΜΟΣ", "Σ", "ς"],
  ...["İstanbul", "i\u0307stanbul", "istanbul", "straße", "STRASSE", "mixed", "MIXED"],
];

describe("a word with letters of any case", () => {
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
