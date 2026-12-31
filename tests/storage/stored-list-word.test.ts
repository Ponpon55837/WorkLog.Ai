// The statement that sifts a stored list before taking it apart finds what taking every list apart finds (#659).
import { describe, expect, it } from "vitest";
import { foldForSearch } from "../../packages/core/src/fold-for-search.js";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { holdsWordSql } from "../../packages/storage/src/search-fold.js";
import { listHoldsWordSql, listWordParameters } from "../../packages/storage/src/stored-list-word.js";
import { randomFrom } from "../helpers/random-text.js";

describe("a word in a stored list", () => {
  const LETTERS = [...'aBΣς"\\,[]/\n\t\u0001é\ufffdu', "\ud83d", "\u{1F333}", "İ"];
  type Next = (bound: number) => number;
  const written = (character: string): string => JSON.stringify(character).slice(1, -1);
  const codes = (character: string, next: Next): string =>
    character
      .split("")
      .map((unit) => unit.charCodeAt(0).toString(16).padStart(4, "0"))
      .map((code) => `\\u${next(2) === 0 ? code : code.toUpperCase()}`)
      .join("");

  // A database an older version imported into may hold the last two.
  it.each<[string, number, (character: string, next: Next) => string]>([
    ["as the product writes it", 1, written],
    ["with its slashes escaped", 2, (character) => (character === "/" ? "\\/" : written(character))],
    ["with characters by their codes", 3, (character, next) => (next(3) === 0 ? codes : written)(character, next)],
  ])("is found where a value holds it, %s", (_spelling, seed, spelt) => {
    const db = openDatabaseConnection(":memory:");
    db.exec("CREATE TABLE lists (id INTEGER PRIMARY KEY, list TEXT)");
    const next = randomFrom(seed);
    const text = (most: number) => Array.from({ length: 1 + next(most) }, () => LETTERS[next(LETTERS.length)]!);
    const insert = db.prepare("INSERT INTO lists (list) VALUES (?)");
    for (let row = 0; row < 400; row += 1) {
      const values = Array.from({ length: next(4) }, () => text(8));
      const texts = values.map((value) => `"${value.map((character) => spelt(character, next)).join("")}"`);
      insert.run(`[${texts.join(",")}]`);
    }
    insert.run(null);
    insert.run("not JSON");
    const sifted = db.prepare(`SELECT id FROM lists WHERE ${listHoldsWordSql("list")}`);
    const every = db.prepare(
      `SELECT id FROM lists WHERE json_valid(list)
       AND EXISTS (SELECT 1 FROM json_each(list) listed WHERE ${holdsWordSql("listed.value")})`,
    );
    let found = 0;
    for (let asked = 0; asked < 600; asked += 1) {
      const word = foldForSearch(text(3).join(""));
      const wanted = every.all(word);
      expect(sifted.all(...listWordParameters(word)), JSON.stringify(word)).toEqual(wanted);
      found += wanted.length;
    }
    expect(found).toBeGreaterThan(1000);
    db.close();
  });
});
