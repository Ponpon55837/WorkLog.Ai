import { describe, expect, it } from "vitest";
import { walkMasking, WRONGS, type Stamp, type Wrong } from "./masking.js";

/** `RT_FULL=1` walks 2 computers over 7 steps and 3 over 6. */
const SIZES: ReadonlyArray<readonly [computers: number, depth: number]> = process.env.RT_FULL
  ? [
      [2, 7],
      [3, 6],
    ]
  : [
      [2, 5],
      [3, 4],
    ];
/** Every choice of the secrets each computer masks at first. */
const rulesOf = (computers: number): number[][] =>
  Array.from({ length: 4 ** computers }, (_, code) =>
    Array.from({ length: computers }, (_unused, i) => (code >> (2 * i)) & 3),
  );
function wrongs(computers: number, depth: number, stamp: Stamp, upgrades: boolean): Record<Wrong, number> {
  const total = Object.fromEntries(WRONGS.map((name) => [name, 0])) as Record<Wrong, number>;
  for (const rules of rulesOf(computers)) {
    const { wrong } = walkMasking(rules, depth, stamp, upgrades);
    for (const name of WRONGS) total[name] += wrong[name].count;
  }
  return total;
}

describe.each(SIZES)("a row masked as it is taken in, %i computers over %i steps", (computers, depth) => {
  it.each([false, true])(
    "loses no edit with the file's vector, rules renewed on the way: %s",
    (upgrades) => {
      const [counted, file] = [
        wrongs(computers, depth, "counted", upgrades),
        wrongs(computers, depth, "file", upgrades),
      ];
      expect([counted["edit lost"], file["edit lost"]]).toEqual([0, 0]);
      // The model does see such histories.
      expect(counted["asked untruly"]).toBeGreaterThan(0);
    },
    600_000,
  );

  it("leaves no untrue question but the one of two maskings of one version", () => {
    const { "edit lost": lost, "asked untruly": untrue } = wrongs(computers, depth, "file, same kept", false);
    expect([lost, untrue]).toEqual([0, 0]);
  }, 600_000);
});
