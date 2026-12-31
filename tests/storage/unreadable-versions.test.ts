// A version that cannot be read (#659): the row stays writable, and no older copy replaces what it says without a
// question. unreadable(v) => the database takes a new author, and v = {author: 1}.
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { parseVersionVector } from "../../packages/core/src/index.js";
import { readableVersionSql } from "../../packages/storage/src/row-versions.js";

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

const [A, B, F] = ["AAAAAAAAAAA", "b-_9bbbbbbb", "~fffffffffff"];

/** The same numbers for the same seed, below `n`. */
function numbers(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % n;
  };
}

describe("which versions can be read", () => {
  const scratch = () => {
    const db = new DatabaseSync(":memory:");
    undo.push(() => db.close());
    const read = db.prepare(`SELECT ${readableVersionSql("vv")} AS readable FROM (SELECT ? AS vv)`);
    return (value: string | number | null | Uint8Array) => (read.get(value) as { readable: number }).readable;
  };

  it.each<[string | number | null | Uint8Array, 0 | 1]>([
    [`{"${A}":1}`, 1],
    [`{"${B}":999999999999999,"${A}":1,"${F}":2}`, 1],
    ['{"constructor":3}', 1],
    [null, 0],
    [5, 0],
    [new TextEncoder().encode(`{"${A}":1}`), 0],
    ["", 0],
    ["[]", 0],
    ["[1]", 0],
    ["{}", 0],
    ["null", 0],
    ["true", 0],
    ['"x"', 0],
    ["not JSON", 0],
    [`{"${A}":1`, 0],
    [`{"${A}":1,}`, 0],
    [`{${A}:1}`, 0],
    [`{"${A}": 1}`, 0],
    [` {"${A}":1}`, 0],
    [`{"${A}":1}\0`, 0],
    [`{"${A}":1}\n`, 0],
    [`{"${A}\\u0000more":1}`, 0],
    [`{"\\u0041AAAAAAAAAA":1}`, 0],
    [`{"${A}":0}`, 0],
    [`{"${A}":-1}`, 0],
    [`{"${A}":+1}`, 0],
    [`{"${A}":0x1}`, 0],
    [`{"${A}":01}`, 0],
    [`{"${A}":1.0}`, 0],
    [`{"${A}":1e2}`, 0],
    [`{"${A}":"7"}`, 0],
    [`{"${A}":true}`, 0],
    [`{"${A}":null}`, 0],
    [`{"${A}":{}}`, 0],
    [`{"${A}":1000000000000000}`, 0],
    [`{"${A}":99999999999999999999999}`, 0],
    [`{"${A}":1,"${A}":1}`, 0],
    ['{"x":1}', 0],
    [`{"${A}A":1}`, 0],
    [`{"~${F}":1}`, 0],
    ['{"é":1}', 0],
    ['{"éAAAAAAAAAA":1}', 0],
  ])("is one question in SQL and in the program: %j is %i", (text, expected) => {
    expect([scratch()(text), Number(parseVersionVector(text) !== undefined)]).toEqual([expected, expected]);
  });

  it("is one question for any text", () => {
    const readable = scratch();
    const next = numbers(659);
    const PIECES = [`"${A}"`, `"${B}"`, `"${F}"`, '"x"', "{", "}", "[", "]", ":", ",", "0", "1", "42", "-", ".", " "];
    const pieces = [...PIECES, "e3", "null", '"', "\\", "~", "_", "\0", "é", "9".repeat(15)];
    let read = 0;
    for (let round = 0; round < 40_000; round += 1) {
      const pairs = Array.from({ length: next(4) }, () => `${pieces[next(4)]}:${pieces[9 + next(4)]}`);
      const letters = [...`{${pairs.join(",")}}`];
      for (let hits = next(3); hits > 0; hits -= 1)
        letters.splice(next(letters.length + 1), next(3), ...(next(2) ? [pieces[next(pieces.length)]!] : []));
      const text = letters.join("");
      const expected = parseVersionVector(text) !== undefined;
      read += Number(expected);
      expect(readable(text), JSON.stringify(text)).toBe(Number(expected));
    }
    expect(read).toBeGreaterThan(1_000);
    expect(read).toBeLessThan(39_000);
  });
});
