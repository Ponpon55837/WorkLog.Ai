/** The rows of one difference with what each does to a count kept over them: −1 for one that left, 1 for one that came. */
export function* signedRows<Row>(
  removed: readonly Row[],
  added: readonly Row[],
): Generator<readonly [row: Row, sign: -1 | 1]> {
  for (const row of removed) yield [row, -1];
  for (const row of added) yield [row, 1];
}
