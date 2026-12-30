import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { buildProjections } from "../helpers/build-projections.js";
import {
  carry,
  entryComputer,
  idsOf,
  tick,
  workSummary,
  type Answered,
  type EntryComputer,
  type Page,
} from "../helpers/entry-computer.js";

let c: EntryComputer;

beforeEach(async () => {
  c = await entryComputer();
  buildProjections(c.store);
});

const work = (key: string, changedFiles: string[], more: object = {}): Promise<string> => {
  tick();
  return c.finalize(key, { changedFiles, ...more });
};
const renames = (...pairs: Array<[from: string, to: string]>) => ({
  changedFileChanges: pairs.map(([previousPath, path]) => ({ path, previousPath, status: "renamed" })),
});
const history = (paths: string[], more: object = {}, at = c): Promise<Answered> =>
  at.agent("work_get_file_history", { projectRoot: at.root, paths, ...more });
const fileOf = async (path: string, more: object = {}, at = c): Promise<Answered> =>
  (await history([path], more, at)).files[0];
/** The hint of the newest Session of `path`. */
const hintOf = async (path: string): Promise<Answered | undefined> =>
  (await fileOf(path)).recent.items[0].renamedFrom as Answered | undefined;

async function anotherProject(name: string): Promise<string> {
  const rootPath = join(dirname(c.root), name);
  mkdirSync(rootPath);
  const project = await c.person("POST", "/projects", { name, rootPath });
  await c.person("PATCH", `/projects/${project.id}`, { status: "tracked" });
  return rootPath;
}

describe("a renamed file, read as an Agent reads it (#572)", () => {
  it("leads from the new name to the work before the rename, without the file that took the old name later", async () => {
    const made = await work("made", ["src/old.ts"]);
    const changed = await work("changed", ["src/old.ts"]);
    const renamed = await work("renamed", ["src/new.ts"], renames(["src/old.ts", "src/new.ts"]));
    const later = await work("later", ["src/new.ts"]);
    const another = await work("another", ["src/old.ts"]);

    const file = await fileOf("src/new.ts");
    expect(idsOf(file.recent)).toEqual([later, renamed]);
    expect(file.totals.sessions).toBe(2);
    const { previousPaths, cursor, uncertain } = file.recent.items[1].renamedFrom;
    expect([previousPaths, uncertain]).toEqual([["src/old.ts"], false]);

    const earlier = await history(previousPaths, { cursor });
    expect(idsOf(earlier as Page)).toEqual([changed, made]);
    // By the name alone the file that took it over comes first.
    expect(idsOf((await fileOf("src/old.ts")).recent)[0]).toBe(another);
  });

  it("gives the hint on the page that lists the rename, and pages the path that was asked for", async () => {
    const before = await work("before", ["a.ts"]);
    const renamed = await work("renamed", ["b.ts"], renames(["a.ts", "b.ts"]));
    const later = [await work("later-1", ["b.ts"]), await work("later-2", ["b.ts"])];
    const first = (await fileOf("b.ts", { limit: 2 })).recent;
    expect(idsOf(first)).toEqual([...later].reverse());
    expect(first.items.some((item: Answered) => "renamedFrom" in item)).toBe(false);
    const next = await history(["b.ts"], { limit: 2, cursor: first.completeness.nextCursor });
    expect(idsOf(next as Page)).toEqual([renamed]);
    const { previousPaths, cursor } = next.items[0].renamedFrom;
    expect(idsOf((await history(previousPaths, { cursor })) as Page)).toEqual([before]);
  });

  it("names each file's own source, several sources as uncertain, and none where no rename says so", async () => {
    await work("apart", ["b1.ts", "b2.ts"], renames(["a1.ts", "b1.ts"], ["a2.ts", "b2.ts"]));
    expect(await hintOf("b1.ts")).toEqual({ previousPaths: ["a1.ts"], uncertain: false, cursor: expect.any(String) });
    expect(await hintOf("b2.ts")).toEqual({ previousPaths: ["a2.ts"], uncertain: false, cursor: expect.any(String) });
    await work("merged", ["one.ts"], renames(["x.ts", "one.ts"], ["y.ts", "one.ts"]));
    expect(await hintOf("one.ts")).toEqual({ previousPaths: ["x.ts", "y.ts"], uncertain: true });
    await work("replaced", ["gone.ts", "came.ts"], {
      changedFileChanges: [
        { path: "gone.ts", status: "deleted" },
        { path: "came.ts", status: "added" },
      ],
    });
    expect(await hintOf("came.ts")).toBeUndefined();
    await work("case", ["readme.md"], renames(["README.md", "readme.md"]));
    expect(await hintOf("readme.md")).toBeUndefined();
    const long = `${"d/".repeat(499)}x`;
    const before = await work("before", [long]);
    await work("long", ["short.ts"], renames([long, "short.ts"]));
    const { previousPaths, cursor } = (await hintOf("short.ts"))!;
    expect(previousPaths).toEqual([long]);
    expect(idsOf((await history(previousPaths, { cursor })) as Page)).toEqual([before]);
  });

  it("takes no rename of a voided Session or of another project", async () => {
    const elsewhere = await anotherProject("elsewhere");
    await work("foreign", ["b.ts"], { projectRoot: elsewhere, ...renames(["a.ts", "b.ts"]) });
    const renamed = await work("renamed", ["b.ts"], renames(["a.ts", "b.ts"]));
    await work("plain", ["b.ts"]);
    expect((await fileOf("b.ts")).totals.sessions).toBe(2);
    await c.person("PATCH", `/sessions/${renamed}/void`, { voided: true, reason: "Wrong." });
    const file = await fileOf("b.ts");
    expect(file.totals.sessions).toBe(1);
    expect(JSON.stringify(file)).not.toContain("renamedFrom");
  });
});

describe("two spellings of one path, read as an Agent reads them (#592)", () => {
  let upper: string;
  let lower: string;

  beforeEach(async () => {
    upper = await work("upper", ["src/Rules.ts"], {
      verification: { status: "failed" },
      ...workSummary({ nextSteps: ["Check the capital one."] }),
    });
    lower = await work("lower", ["src/rules.ts"]);
    await work("unique", ["src/Unique.ts"]);
  });

  /** The one answer of a spelling: its Sessions, open items, failures and what needs a look. */
  const summary = (file: Answered) => ({
    ids: idsOf(file.recent),
    pending: file.totals.pendingItems,
    verification: file.totals.verification,
    attention: idsOf({ items: file.attention ?? [] }),
  });
  const onlyUpper = () => ({ ids: [upper], pending: 1, verification: { failed: 1 }, attention: [] });
  const onlyLower = () => ({ ids: [lower], pending: 0, verification: { passed: 1 }, attention: [] });

  it("are one answer that names both by default, and one each when asked exactly", async () => {
    for (const path of ["src/Rules.ts", "src/rules.ts", "SRC/RULES.TS"]) {
      const file = await fileOf(path);
      expect(idsOf(file.recent)).toEqual([lower, upper]);
      expect(file.spellings).toEqual([
        { path: "src/Rules.ts", sessions: 1 },
        { path: "src/rules.ts", sessions: 1 },
      ]);
    }
    const { files } = await history(["src/Rules.ts", "src/rules.ts"], { match: "exact" });
    expect(files.map(summary)).toEqual([onlyUpper(), onlyLower()]);
    // The failure of the other spelling is no longer among what needs a look.
    expect((await fileOf("src/rules.ts", { limit: 1 })).attention).toHaveLength(1);
    expect((await fileOf("src/rules.ts", { limit: 1, match: "exact" })).attention ?? []).toEqual([]);
    expect(summary(await fileOf(".\\src\\Rules.ts", { match: "exact" }))).toEqual(onlyUpper());
  });

  it("tell an exact miss from no history, and leave a single spelling found by any case", async () => {
    const missed = await fileOf("SRC/RULES.TS", { match: "exact" });
    expect([missed.totals.sessions, missed.spellings.length]).toEqual([0, 2]);
    const unique = await fileOf("SRC/UNIQUE.TS");
    expect([unique.totals.sessions, unique.spellings]).toEqual([1, undefined]);
  });

  it("answer alike on another computer that took the project's file", async () => {
    const other = await entryComputer({ tracked: false });
    await carry(c, other);
    buildProjections(other.store);
    expect(summary(await fileOf("src/Rules.ts", { match: "exact" }, other))).toEqual(onlyUpper());
    expect(summary(await fileOf("src/rules.ts", { match: "exact" }, other))).toEqual(onlyLower());
  });

  it("take a cursor for the spelling and the match it was made for only", async () => {
    const second = await work("lower-2", ["src/rules.ts"]);
    const exact = { match: "exact", limit: 1 };
    const first = (await fileOf("src/rules.ts", exact)).recent;
    expect(idsOf(first)).toEqual([second]);
    const { nextCursor: cursor } = first.completeness;
    expect(idsOf((await history(["src/rules.ts"], { ...exact, cursor })) as Page)).toEqual([lower]);
    for (const [path, match] of [
      ["src/Rules.ts", "exact"],
      ["src/rules.ts", "key"],
    ] as const) {
      expect((await history([path], { match, cursor })).outcome).toBe("invalid_cursor");
    }
  });
});
