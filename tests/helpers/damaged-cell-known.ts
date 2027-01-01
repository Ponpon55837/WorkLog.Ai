/*
 * What one bad text breaks today: a line of `tests/fixtures/damaged-cell-known.jsonl` for each column, damage and entry,
 * with the wrong result that is seen. It is empty: every fault was mended, and no line is ever added. Every run tries the
 * cells of its lines, and is red for a line whose result is another now. Only `DAMAGED_CELLS=every` is sure to try the cell of
 * a line that went, so run its test file so once.
 *
 *   H1  a stored text is used as the type it should have, and a call about other records too throws
 *   H2  a diagram that cannot be read stops whatever masks the whole database or project
 *   H3  one derived text stops the projection that brings the files of new Sessions, or hides Knowledge a Session touched
 *   H4  the answer cannot be told from the one of an empty text, or misses other records
 *   H5  a write or an import acts on a text that cannot be read as if it was empty
 *   H6  a write replaces the bad text, and nothing keeps it
 *   H7  the export hands on a bad text that the import refuses together with the whole file
 *   M1  only what is done with the damaged record throws, or is told as failed without a reason
 *   L1  a value of another type is handed on as if it was a good one
 */
import { appendFileSync, readFileSync } from "node:fs";
import { expect } from "vitest";
import { DAMAGES, type Column, type Damage } from "./damaged-cell.js";

export type Row = "first" | "last";

export interface Cell<Text = Damage> {
  readonly column: Column;
  readonly damage: Text;
  /** Which of the rows that hold a value has the bad text. */
  readonly row: Row;
}

interface KnownCell extends Omit<Cell, "row"> {
  readonly finding: string;
  /** `each` where the first row and the last give the same result; a run of a part takes the first. */
  readonly row: Row | "each";
  /** The operation of MCP, the route of REST, or the title of a run on the whole database. */
  readonly entry: string;
  readonly result: string;
}

const EVERY = process.env.DAMAGED_CELLS === "every";

const KNOWN: readonly KnownCell[] = readFileSync(
  new URL("../fixtures/damaged-cell-known.jsonl", import.meta.url),
  "utf8",
)
  .split("\n")
  .filter(Boolean)
  .map((line) => JSON.parse(line) as KnownCell);

/** A message without the names the test runner gives to imports. */
export const plain = (message: string) => message.replaceAll(/\(0 , __vite_ssr_import_\d+__\.(\w+)\)/gu, "$1");

const nameOf = ({ column, damage, row }: Cell) => `${column}, ${damage}, ${row} row`;

/** Adds the cell to the file `DAMAGED_CELLS_OUT` names, as a line of the list; without a result where no row can hold the text. */
function noted(line: object): void {
  if (process.env.DAMAGED_CELLS_OUT) appendFileSync(process.env.DAMAGED_CELLS_OUT, `${JSON.stringify(line)}\n`);
}

/**
 * Tries the known cells of an entry, then one choice of damage and row for each column (all of them with
 * `DAMAGED_CELLS=every`), counted on from `start`. What is wrong, and only that, has to be what the list says.
 */
export async function tryCells(
  entry: string,
  columns: readonly Column[],
  { rows, start }: { readonly rows: readonly Row[]; readonly start: number },
  resultOf: (cell: Cell) => string | undefined | Promise<string | undefined>,
): Promise<void> {
  const known = KNOWN.filter((cell) => cell.entry === entry).flatMap(({ row, ...cell }) =>
    (row === "each" ? rows : [row]).map((one, at) => ({ ...cell, row: one, isAlways: at === 0 })),
  );
  const choices = rows.flatMap((row) => DAMAGES.map((damage) => ({ damage, row })));
  const others = columns.flatMap((column, at) =>
    (EVERY ? choices : [choices[(start + at) % choices.length]!]).map((choice): Cell => ({ column, ...choice })),
  );
  const cells = new Map([...known.filter(({ isAlways }) => isAlways), ...others].map((cell) => [nameOf(cell), cell]));
  const wrong: Record<string, string> = {};
  for (const [name, { column, damage, row }] of cells) {
    const result = await resultOf({ column, damage, row });
    noted({ column, damage, row, entry, result });
    if (result) wrong[name] = result;
  }
  const expected = known.filter((cell) => cells.has(nameOf(cell)));
  expect(wrong).toEqual(Object.fromEntries(expected.map((cell) => [nameOf(cell), cell.result])));
}
