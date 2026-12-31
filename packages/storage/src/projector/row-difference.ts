import { decode, type Cell } from "@work-intelligence/core";

/** The rows of one difference with what each does to a count kept over them: −1 for one that left, 1 for one that came. */
export function* signedRows<Row>(
  removed: readonly Row[],
  added: readonly Row[],
): Generator<readonly [row: Row, sign: -1 | 1]> {
  for (const row of removed) yield [row, -1];
  for (const row of added) yield [row, 1];
}

/** What a projection holds is not what the facts say, and only making it from them again can mend it. */
export abstract class SpoiledProjectionError extends Error {}

/** What is kept over the rows lacks what they lost, so it is not theirs. */
export class KeptCountError extends SpoiledProjectionError {
  constructor(table: string, rows: string) {
    super(`${table} does not hold what ${rows} lost.`);
  }
}

/** Nobody can read a value the projection itself wrote. */
export class UnreadableProjectionError extends SpoiledProjectionError {
  constructor(column: string) {
    super(`${column} holds a value that cannot be read.`);
  }
}

/** A value a projection wrote in `column`; one nobody can read is an `UnreadableProjectionError`. */
export function projectionValue<T>(column: string, cell: Cell<T>, text: string | null): NonNullable<T> {
  const read = decode(cell, text);
  if (read.kind !== "value") throw new UnreadableProjectionError(column);
  return read.value;
}
