import { expect, it } from "vitest";
import { redactNewText } from "../../packages/storage/src/secret-redaction.js";

// m secrets among h markers already in the text, one block so the two content readings run.
const textOf = (m: number): string =>
  `${"[REDACTED:secret] and password=Hunter2abcXYZ12345 here\n".repeat(m)}<private>x</private>`;

it("p6 cost: mapping m hits among h earlier markers grows linearly", () => {
  const sizes = [4000, 8000, 16000, 32000];
  const rows = sizes.map((m) => {
    const text = textOf(m);
    const times: number[] = [];
    let k = 0;
    for (let i = 0; i < 3; i += 1) {
      const start = performance.now();
      k = redactNewText(text).redactions.total;
      times.push(performance.now() - start);
    }
    return { m, length: text.length, k, ms: Math.round(Math.min(...times)) };
  });
  console.log(JSON.stringify(rows));
  expect(rows[0]!.k).toBe(sizes[0]! + 1);
  // Doubling the input three times: linear is 8x, quadratic is 64x.
  expect(rows[3]!.ms / Math.max(rows[0]!.ms, 1)).toBeLessThan(12);
});
