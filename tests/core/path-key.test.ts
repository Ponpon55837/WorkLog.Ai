import { describe, expect, it } from "vitest";
import { pathExact, pathKey, pathNeedle } from "../../packages/core/src/path-key.js";

const NONE = undefined;

/** [spelling, pathExact, pathKey when it differs from pathExact] */
const VECTORS: ReadonlyArray<readonly [string, string | undefined, string?]> = [
  ["src\\app\\Main.ts", "src/app/Main.ts", "src/app/main.ts"],
  ["./src/a.ts", "src/a.ts"],
  ["././src/a.ts", "src/a.ts"],
  [".\\src\\a.ts", "src/a.ts"],
  [".//a.ts", "a.ts"],
  ["src//lib///a.ts", "src/lib/a.ts"],
  ["\\\\server\\share\\a.ts", "/server/share/a.ts"],
  ["//server/share/a.ts", "/server/share/a.ts"],
  ["\\\\?\\C:\\w\\a.ts", "/?/C:/w/a.ts", "/?/c:/w/a.ts"],
  ["C:\\Work\\A.ts", "C:/Work/A.ts", "c:/work/a.ts"],
  ["C:a.ts", "C:a.ts", "c:a.ts"],
  ["C:\\", "C:", "c:"],
  ["src/lib/", "src/lib"],
  ["/", NONE],
  ["//", NONE],
  ["", NONE],
  ["./", NONE],
  [".//", NONE],
  ["././", NONE],
  [".", NONE],
  ["./.", NONE],
  ["/.", NONE],
  ["..", ".."],
  ["src/../a.ts", "src/../a.ts"],
  ["a/./b", "a/b"],
  ["./a", "a"],
  ["a/.", "a"],
  ["a/./././b", "a/b"],
  ["/srv/./a", "/srv/a"],
  ["a\\.\\b", "a/b"],
  [".env", ".env"],
  ["a/.b/c", "a/.b/c"],
  ["a/.../b.", "a/.../b."],
  ["docs/cafe\u0301.md", "docs/cafe\u0301.md", "docs/caf\u00e9.md"],
  ["J\u030c.ts", "J\u030c.ts", "\u01f0.ts"],
  ["\u0130.ts", "\u0130.ts", "i\u0307.ts"],
  ["\u039f\u03a3/\u039f\u03a3.ts", "\u039f\u03a3/\u039f\u03a3.ts", "\u03bf\u03c2/\u03bf\u03c3.ts"],
  ["a/\ud800.ts", "a/\ufffd.ts"],
  ["\udc00\ud800", "\ufffd\ufffd"],
  ["\ud84a\udc4a.ts", "\ud84a\udc4a.ts"],
  [" a .ts ", " a .ts "],
  ["a\tb\nc\u0001", "a\tb\nc\u0001"],
  ["a\0b", NONE],
  ["src/a.ts#L3", "src/a.ts#L3", "src/a.ts#l3"],
  ["src/a.ts:12", "src/a.ts:12"],
];

const ATOMS = [
  "/",
  "\\",
  ".",
  "..",
  "./",
  "a",
  "A",
  "\u0130",
  "\u03a3",
  "e\u0301",
  " ",
  ":1",
  "\ud800",
  "\udc00",
  "\u0307",
  "C:",
  "\0",
  "\n",
  "\u0338",
  "\ufacf",
  "\uac00",
  "\u1100\u1161",
];

describe("pathExact and pathKey", () => {
  it.each(VECTORS.map((vector) => ({ spelling: vector[0], exact: vector[1], key: vector[2] ?? vector[1] })))(
    "$spelling",
    ({ spelling, exact, key }) => {
      expect(pathExact(spelling)).toBe(exact);
      if (exact !== undefined) expect(pathKey(exact)).toBe(key);
    },
  );

  it("are idempotent, and a key is itself an exact path, over every join of up to four atoms", () => {
    let joins = [""];
    const broken: string[] = [];
    let paths = 0;
    for (let length = 0; length < 4; length += 1) {
      joins = joins.flatMap((head) => ATOMS.map((atom) => head + atom));
      for (const spelling of joins) {
        const exact = pathExact(spelling);
        if (exact === undefined) continue;
        paths += 1;
        const key = pathKey(exact);
        if (pathExact(exact) !== exact || pathKey(key) !== key || pathExact(key) !== key) broken.push(spelling);
      }
    }
    expect(broken).toEqual([]);
    expect(paths).toBeGreaterThan(100_000);
  });
});

describe("pathNeedle", () => {
  it.each([
    ["./Src\\Deep//A.ts", "src/deep/a.ts"],
    ["/.//src/", "src/"],
    ["../src", "../src"],
    ["ΟΔΟΣ", "οδοσ"],
    ["Cafe\u0301", "café"],
  ])("seeks %s as %s", (typed, sought) => {
    expect(pathNeedle(typed)).toBe(sought);
  });
});
