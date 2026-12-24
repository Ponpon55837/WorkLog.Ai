import { expect, it } from "vitest";
import { redactNewText } from "../../packages/storage/src/secret-redaction.js";

// m secrets among h markers already in the text, one block so the two content readings run.
const textOf = (m: number): string =>
  `${"[REDACTED:secret] and password=Hunter2abcXYZ12345 here\n".repeat(m)}<private>x</private>`;

/** What this thread itself spent, so other tests taking the processor meanwhile do not count as growth. */
function ownMilliseconds(work: () => void): number {
  const before = process.threadCpuUsage();
  work();
  const spent = process.threadCpuUsage(before);
  return (spent.user + spent.system) / 1000;
}

it("p6 cost: mapping m hits among h earlier markers grows linearly", () => {
  // Each size maps the same markers in total: 32 texts of 4,000 or 4 of 32,000. Linear is 1x, quadratic is 8x, and both
  // sums are far above one tick of the thread's clock (15.6 ms on Windows).
  const rows = [
    { m: 4_000, times: 32, k: 0, ms: 0 },
    { m: 32_000, times: 4, k: 0, ms: 0 },
  ].map((row) => ({ ...row, text: textOf(row.m) }));
  // The sizes take turns, so a slow stretch of the machine falls on both.
  for (let round = 0; round < 4; round += 1) {
    for (const row of rows) {
      row.ms += ownMilliseconds(() => {
        for (let i = 0; i < row.times / 4; i += 1) row.k = redactNewText(row.text).redactions.total;
      });
    }
  }
  console.log(JSON.stringify(rows.map(({ m, times, k, ms }) => ({ m, times, k, ms: Math.round(ms) }))));
  expect(rows[0]!.k).toBe(rows[0]!.m + 1);
  expect(rows[1]!.ms / rows[0]!.ms).toBeLessThan(3);
});
