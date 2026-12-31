// The cells whose damage still gives a wrong result, each asked every time. A fault that is mended, or that becomes
// another one, turns its row red: the row is taken off the list, and `MOST` goes down with it. It never goes up.
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { damageColumn, ENTRIES, unfixedWorld, type UnfixedCell } from "../helpers/unfixed-cells.js";

const MOST = 18;
const LIST = new URL("../fixtures/unfixed-cells.json", import.meta.url);
const rows = JSON.parse(readFileSync(LIST, "utf8")) as UnfixedCell[];
const nameOf = ({ column, damage, entry }: UnfixedCell) => `${column} | ${damage} | ${entry}`;

it("lists as many rows as it may, each once", () => {
  expect(rows).toHaveLength(MOST);
  expect(new Set(rows.map(nameOf)).size).toBe(rows.length);
});

it.each(rows.map((row) => [nameOf(row), row] as const))("still shows what the list says: %s", async (_name, row) => {
  const ask = ENTRIES[row.entry]![row.column]!;
  const whole = await ask(await unfixedWorld(row.entry));
  const world = await unfixedWorld(row.entry);
  damageColumn(world, row.column, row.damage);
  expect(await ask(world)).toBe(row.result);
  expect(row.result, "the list says what a cell that is not damaged shows").not.toBe(whole);
});
