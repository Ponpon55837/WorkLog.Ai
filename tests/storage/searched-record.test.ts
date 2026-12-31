// A Knowledge record is found by a word exactly where one of its values holds it, however its lists are written (#659).
import { afterEach, describe, expect, it } from "vitest";
import { parseListSearchTerms } from "../../packages/core/src/list-search-terms.js";
import { foldForSearch } from "../../packages/core/src/fold-for-search.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { recordHoldsSql, registerListSearchFunctions } from "../../packages/storage/src/list-search-scan.js";
import { holdsWordSql } from "../../packages/storage/src/search-fold.js";
import { randomFrom } from "../helpers/random-text.js";

type Next = (bound: number) => number;
type Row = { title: string; list: string | null };

let db: ReturnType<typeof openDatabaseConnection>;
afterEach(() => db.close());

function store(rows: readonly Row[]) {
  db = openDatabaseConnection(":memory:");
  registerListSearchFunctions(db);
  db.exec("CREATE TABLE records (id INTEGER PRIMARY KEY, title TEXT, list TEXT)");
  const insert = db.prepare("INSERT INTO records (title, list) VALUES (?, ?)");
  for (const { title, list } of rows) insert.run(title, list);
  const holds = db.prepare(`SELECT id FROM records WHERE ${recordHoldsSql(["title"], ["list"])}`);
  const valueByValue = db.prepare(
    `SELECT id FROM records WHERE ${holdsWordSql("title")} OR EXISTS (
       SELECT 1 FROM json_each(CASE WHEN json_valid(list) AND json_type(list) = 'array' THEN list ELSE '[]' END) listed
       WHERE listed.type = 'text' AND ${holdsWordSql("listed.value")})`,
  );
  return {
    found: (...words: string[]) => holds.all(JSON.stringify(words)).map(({ id }) => id),
    wanted: (word: string) => valueByValue.all(word, word).map(({ id }) => id),
  };
}

const written = (character: string): string => JSON.stringify(character).slice(1, -1);
const codes = (character: string, next: Next): string =>
  character
    .split("")
    .map((unit) => unit.charCodeAt(0).toString(16).padStart(4, "0"))
    .map((code) => `\\u${next(2) === 0 ? code : code.toUpperCase()}`)
    .join("");

describe("a record searched by its values", () => {
  const LETTERS = [...'aBΣς""\\,[]/  \n\t\u0001é\ufffdu', "\u{1F333}", "İ"];

  // A database an older version imported into may hold the last two.
  it.each<[string, number, (character: string, next: Next) => string]>([
    ["as the product writes it", 1, written],
    ["with its slashes escaped", 2, (character) => (character === "/" ? "\\/" : written(character))],
    ["with characters by their codes", 3, (character, next) => (next(3) === 0 ? codes : written)(character, next)],
  ])("is found by the words of a search that one of its values holds, %s", (_spelling, seed, spelt) => {
    const next = randomFrom(seed);
    const text = (most: number) => Array.from({ length: 1 + next(most) }, () => LETTERS[next(LETTERS.length)]!);
    const texts: string[] = [];
    const rows = Array.from({ length: 100 }, () => {
      const values = Array.from({ length: next(4) }, () => text(8));
      const title = text(4).join("");
      texts.push([title, ...values.map((value) => value.join(""))].join('","'));
      const list = values.map((value) => `"${value.map((character) => spelt(character, next)).join("")}"`);
      return { title, list: `[${list.join(next(2) === 0 ? "," : ", ")}]` };
    });
    const { found, wanted } = store(rows);
    const everyId = rows.map((_row, index) => index + 1);
    let hits = 0;
    let crossing = 0;
    for (let asked = 0; asked < 1500; asked += 1) {
      const source = Array.from(texts[next(texts.length)]!);
      const from = next(source.length);
      // A piece of the values as a list writes them, so many reach over two: as words, and as one phrase.
      const piece = asked % 3 === 0 ? text(4).join("") : source.slice(from, from + 1 + next(12)).join("");
      for (const query of [piece, `"${piece.replaceAll('"', "")}"`]) {
        const { terms } = parseListSearchTerms(query);
        const holdingAll = terms.map(wanted).reduce((all, ids) => all.filter((id) => ids.includes(id)), everyId);
        expect(found(...terms), JSON.stringify(query)).toEqual(holdingAll);
        for (const word of terms) {
          const expected = wanted(word);
          expect(found(word), JSON.stringify(word)).toEqual(expected);
          hits += expected.length;
          if (word.includes('","')) crossing += 1;
        }
      }
    }
    expect(hits).toBeGreaterThan(5000);
    expect(crossing).toBeGreaterThan(50);
  });

  // What an older import may have left in a list, beside the lists the product writes.
  it("is found by what its lists hold as texts, whatever else stands in them", () => {
    const next = randomFrom(4);
    const letters = ["a", "B", '"', "\\", ",", "[", "]", "1", "n", "\n", " ", "\u2028", "İ", "null"];
    const text = (most: number) => Array.from({ length: next(most) }, () => letters[next(letters.length)]!).join("");
    const others = [1, null, true, { a: "b" }, ["a", "b,n"]];
    const shapes: ((list: string) => string)[] = [
      (list) => list,
      (list) => list,
      (list) => list.replaceAll(",", ", "),
      (list) => list.slice(0, -1),
      (list) => list.replace("a", "\\u0061"),
      // A control character as it is, which JSON does not allow in a string.
      (list) => list.replaceAll("\\n", "\n"),
    ];
    const rows = Array.from({ length: 400 }, () => {
      const values = Array.from({ length: next(4) }, () => (next(6) > 0 ? text(4) : others[next(others.length)]));
      return { title: text(3), list: shapes[next(shapes.length)]!(JSON.stringify(values)) };
    });
    const { found, wanted } = store(rows);
    const everyId = rows.map((_row, index) => index + 1);
    let hits = 0;
    for (let asked = 0; asked < 1500; asked += 1) {
      const words = Array.from({ length: 1 + next(3) }, () => foldForSearch(text(4)) || "a");
      const holdingAll = words.map(wanted).reduce((all, ids) => all.filter((id) => ids.includes(id)), everyId);
      expect(found(...words), JSON.stringify(words)).toEqual(holdingAll);
      hits += holdingAll.length;
    }
    expect(hits).toBeGreaterThan(5000);
  });

  it("has no value of a list that is none, and only the texts of one that holds more", () => {
    const { found } = store([
      { title: "x", list: "not JSON" },
      { title: "x", list: '{"key":"value"}' },
      { title: "x", list: null },
      { title: "x", list: '[1,true,null,["inner"],"Text"]' },
      { title: "x", list: '["broken\nline"]' },
      { title: "x", list: '["one","two"]' },
    ]);
    const outside = ["not", "key", "value", "1", "true", "null", "inner", "broken", ",", "[", '","', 'one","two'];
    for (const word of outside) expect(found(word), word).toEqual([]);
    expect(found("text")).toEqual([4]);
    expect(found("one", "two")).toEqual([6]);
  });
});
