import { rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { pathExact } from "../../packages/core/src/index.js";
import { InvalidChangedPathError, normalizeChangedFilePath } from "../../packages/storage/src/session-record-codecs.js";
import { randomFrom } from "../helpers/random-text.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const directory = makeTemporaryDirectory("wi-changed-path-");
afterAll(() => rmSync(directory, { recursive: true, force: true }));

/** A folder that exists, one that does not, and one whose own name holds the other separator. */
const ROOTS = [directory, resolve("/fictional/orchard"), join(directory, "a\\b")];
const PIECES = ["/", "\\", "..", ".", " ", "a", "b.ts", "樹", "\t"] as const;

/** The path stored for `value`, or null when it is refused. */
function stored(root: string, value: string): string | null {
  try {
    return normalizeChangedFilePath(root, value);
  } catch (error) {
    if (error instanceof InvalidChangedPathError) return null;
    throw error;
  }
}

describe("the path a changed file is stored under", () => {
  it.each([
    ["src\\a.ts", "src/a.ts"],
    ["a\\..\\b", "b"],
    ["a\\.\\\\b", "a/b"],
    ["./ a.ts", "a.ts"],
    ["a.ts /", "a.ts"],
    ["a b/ c.ts", "a b/ c.ts"],
    ["a\\..\\..\\b", null],
    ["./ ../b", null],
    ["a\\..", null],
  ])("reads %j as %j", (value, path) => {
    for (const root of ROOTS) expect(stored(root, value)).toBe(path);
  });

  it("is given back by a second normalization and by what the readers and the queries compare by", () => {
    const random = randomFrom(2);
    let kept = 0;
    for (let round = 0; round < 20_000; round++) {
      const root = ROOTS[random(ROOTS.length)]!;
      const spelled = Array.from({ length: 1 + random(9) }, () => PIECES[random(PIECES.length)]!).join("");
      const value = random(6) === 0 ? `${root}/${spelled}` : spelled;
      const path = stored(root, value);
      if (path === null) continue;
      kept += 1;
      expect({ value, again: stored(root, path) }).toEqual({ value, again: path });
      expect({ value, exact: pathExact(path) }).toEqual({ value, exact: path });
      expect(path.split("/")).not.toContain("..");
    }
    expect(kept).toBeGreaterThan(5_000);
  });
});
