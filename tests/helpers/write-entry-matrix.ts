import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  disturbed,
  DISTURBANCES,
  failing,
  undisturbed,
  WriteWorlds,
  type Call,
  type Disturbance,
  type Steps,
  type Undisturbed,
  type WriteEntry,
} from "./write-world.js";

/** `WRITE_STEPS=every` tries every statement of each call; the edges of its write transactions are the default. */
const STEPS: Steps = process.env.WRITE_STEPS === "every" ? "every" : "edges";
const TIMEOUT_MS = STEPS === "every" ? 600_000 : 60_000;

/** Every entry × every disturbance, and × a failure of each step. */
export function describeWriteEntries(
  entries: Readonly<Record<string, WriteEntry>>,
  callOf: (name: string) => Call,
): void {
  let worlds: WriteWorlds;
  let points = 0;
  const plain = new Map<string, Undisturbed>();
  const plainOf = async (name: string): Promise<Undisturbed> => {
    const known = plain.get(name) ?? (await undisturbed(worlds, callOf(name), entries[name]!));
    plain.set(name, known);
    return known;
  };
  const passes = (tried: { points: number; wrong: string[] }): void => {
    points += tried.points;
    expect(tried.wrong).toEqual([]);
  };

  beforeAll(() => {
    worlds = new WriteWorlds();
  });
  afterAll(() => {
    worlds.close();
    if (STEPS === "every") process.stdout.write(`${points} points tried\n`);
  });

  describe.each(Object.keys(entries))("%s", (name) => {
    it("stores when nothing happens", async () => {
      const { answer, stored } = await plainOf(name);
      expect(answer, JSON.stringify(answer)).toMatchObject({ failed: false });
      expect(stored, JSON.stringify(answer)).toBe(true);
    });

    it.each(Object.keys(DISTURBANCES) as Disturbance[])(
      "%s: refuses whole or answers its commit",
      async (act) => passes(await disturbed(worlds, callOf(name), entries[name]!, await plainOf(name), act, STEPS)),
      TIMEOUT_MS,
    );

    it(
      "answers an error only when nothing was stored",
      async () => passes(await failing(worlds, callOf(name), entries[name]!, await plainOf(name), STEPS)),
      TIMEOUT_MS,
    );
  });
}
