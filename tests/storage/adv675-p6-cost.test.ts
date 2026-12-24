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
  const rows = [4000, 8000, 16000, 32000].map((m) => ({ m, text: textOf(m), k: 0, ms: Infinity }));
  // Every size in each round, so a slow stretch of the machine falls on all of them.
  for (let round = 0; round < 3; round += 1) {
    for (const row of rows) {
      const spent = ownMilliseconds(() => {
        row.k = redactNewText(row.text).redactions.total;
      });
      row.ms = Math.min(row.ms, spent);
    }
  }
  console.log(JSON.stringify(rows.map(({ m, text, k, ms }) => ({ m, length: text.length, k, ms: Math.round(ms) }))));
  expect(rows[0]!.k).toBe(rows[0]!.m + 1);
  // Doubling the input three times: linear is 8x, quadratic is 64x.
  expect(rows[3]!.ms / Math.max(rows[0]!.ms, 1)).toBeLessThan(12);
});
