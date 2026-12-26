import { describe, expect, it } from "vitest";
import { appliesToEntryKeys, appliesToLookupKeys } from "../../packages/storage/src/applies-to-keys.js";
import { appliesToStrength } from "../../packages/storage/src/applies-to-match.js";
import { normalizePath, type PathContext } from "../../packages/storage/src/search-text.js";

const PLAIN: PathContext = { name: "Demo", rootPath: "C:\\Work\\Demo" };

/** What the readers ask: the entry as this project reads it covers the path, and is it among the candidates. */
function judge(raw: string, path: string, contexts: PathContext[]) {
  const pattern = normalizePath(raw, contexts);
  const queried = normalizePath(path, contexts);
  const hit = Boolean(pattern && queried) && appliesToStrength(pattern, queried) > 0;
  const lookup = new Set(appliesToLookupKeys([queried], contexts));
  return { hit, candidate: appliesToEntryKeys(raw).some((key) => lookup.has(key)) };
}

describe("appliesTo keys", () => {
  it.each([
    ["src/a.ts", "src/a.ts"],
    ["src/a.ts", "packages/x/src/a.ts"],
    ["packages/x/src/a.ts", "src/a.ts"],
    ["packages/x/src", "packages/x/src/deep/a.ts"],
    ["packages/x/src/a.ts", "packages/x"],
    ["packages/x/src/a.ts", "x"],
    ["**/*.ts", "a.ts"],
    ["**", "a/b"],
    ["*", "a"],
    ["src/**", "src/a"],
    ["src/**/a.ts", "src/a.ts"],
    ["a**/b/*.ts", "ax/b/c.ts"],
    ["src/{a,b}/*.ts", "src/{a,b}/c.ts"],
    ["src/[ab]/*.ts", "src/[ab]/c.ts"],
    ["src/?.ts", "src/a.ts"],
    ["SRC/A.TS", "src/a.ts"],
    ["src/a/", "src/a/b.ts"],
    ["src\\a\\**", "src/a/b.ts"],
    ["./src/*.ts", "src/a.ts"],
    ["文件/**/設計?.md", "文件/a/設計一.md"],
    ["src/a.ts#L12", "src/a.ts:3"],
    ["src//a/*.ts", "src//a/b.ts"],
    ["C:\\Work\\Demo\\**\\*.ts", "a.ts"],
    ["demo/**/*.ts", "a.ts"],
    ["demo/*", "a.ts"],
    ["İ/K/*.ts", "i̇/k/a.ts"],
  ])("%s, which covers %s, is a candidate", (raw, path) => {
    expect(judge(raw, path, [PLAIN])).toEqual({ hit: true, candidate: true });
  });

  const spellings = ["src/caf\u00e9/A.ts", "SRC/CAF\u00c9/a.ts", "src/cafe\u0301/a.ts", "Src/CAFE\u0301/A.TS"];

  it.each(spellings.flatMap((raw) => spellings.map((path) => [raw, path] as const)))(
    "keys %j and %j alike; the matcher alone tells their composition apart",
    (raw, path) => {
      const composed = (text: string) => text === text.normalize("NFC");
      expect(judge(raw, path, [PLAIN])).toEqual({ hit: composed(raw) === composed(path), candidate: true });
    },
  );

  it("cuts a root and a name of either composition, and keys what is left", () => {
    for (const name of ["caf\u00e9", "cafe\u0301"]) {
      const contexts = [{ name, rootPath: `/work/${name}` }];
      for (const raw of [`${name}/**/*.ts`, `/work/${name}/**/*.ts`, `${name.toUpperCase()}/*/*.ts`]) {
        expect(judge(raw, "src/a.ts", contexts), raw).toEqual({ hit: true, candidate: true });
      }
    }
  });

  it("finds a plain entry written under a root that holds a wildcard, by a folder", () => {
    const starred = { name: "demo", rootPath: "/home/a*b/demo" };
    expect(judge("/home/a*b/demo/src/x/y.ts", "src/x", [starred])).toEqual({ hit: true, candidate: true });
  });

  it.each(["", " ", "/", "./"])("has no key for an entry that is empty once normalized: %j", (raw) => {
    expect(appliesToEntryKeys(raw)).toEqual([]);
  });

  it("misses none of 200,000 random pairs the matcher accepts", () => {
    let seed = 20_261_226;
    const next = (n: number) => {
      seed = (Math.imul(seed, 1_103_515_245) + 12_345) >>> 0;
      return Math.floor((seed / 2 ** 32) * n);
    };
    const pick = <T>(values: readonly T[]): T => values[next(values.length)]!;
    const segments = ["a", "b", "A", "demo", "work", "a.ts", "b.ts", "設", "é", "\ud800", "x\0y", "{a,b}", "[ab]"];
    segments.push("e\u0301", "E\u0301", "\u00c9", "\u212a", "\u1100\u1161", "\uac00");
    const wild = ["*", "**", "***", "?", "*.ts", "a*", "*b", "a**", "**b", "a?ts", "?.ts", "", "a#L1", "a:1"];
    const roots = ["/work/demo", "/w*k/demo", "/work/d?mo", "C:\\A\\b\\", "/a/**", "/", "/設/É"];
    const names = ["demo", "a", "a/b", "*", "a*", "", "Work"];
    const path = (parts: readonly string[]) => {
      const written = Array.from({ length: 1 + next(5) }, () => pick(parts)).join(pick(["/", "/", "/", "\\"]));
      return pick(["", "", "", "./", "/"]) + written + pick(["", "", "/", " "]);
    };
    let hits = 0;
    const missed: unknown[] = [];
    for (let round = 0; round < 200_000; round += 1) {
      const contexts = Array.from({ length: 1 + next(2) }, () => ({ name: pick(names), rootPath: pick(roots) }));
      const under = pick(["", "", "", `${pick(contexts).rootPath}/`, `${pick(contexts).name}/`]);
      const raw = under + path(next(3) ? [...segments, ...wild] : segments);
      const queried = next(3) ? path(segments) : raw.replace(/\*+|\?/g, () => pick(["", "a", "b", "a/b"]));
      const { hit, candidate } = judge(raw, queried, contexts);
      if (hit) hits += 1;
      if (hit && !candidate) missed.push({ raw, queried, contexts });
    }
    expect(missed.slice(0, 3)).toEqual([]);
    expect(hits).toBeGreaterThan(20_000);
  });
});
