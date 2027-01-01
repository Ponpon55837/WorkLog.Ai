// What a file hotspot says beyond its count: the four kinds of verification, what was done to the file, and the search
// by name. The truth is plain loops over the `sessions` rows, sharing no SQL with the reader.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { hotspotQuerySchema } from "../../packages/schema/src/index.js";
import type { HotspotQuery, HotspotResult } from "../../packages/core/src/index.js";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { vmStepsAvailable } from "../../packages/storage/src/query/read-probe.js";
import { observeReads } from "../helpers/observe-reads.js";
import { all, run } from "../helpers/projector-toy.js";
import { closeStore, openStore, settle, type Opened } from "../helpers/session-paths-world.js";

type Answer = Extract<HotspotResult, { outcome: "hotspots" }>;
interface Change {
  path: string;
  status: string;
  previousPath?: string;
}

const DAY = 86_400_000;
const FROM = "2026-01-01";
const VERIFICATIONS: Array<string | null> = [
  '{"status":"passed"}',
  '{"status":"passed","gaps":[]}',
  '{"status":"passed","gaps":["Not run on Windows."]}',
  '{"status":"failed"}',
  '{"status":"failed","gaps":["The rest was not reached."]}',
  '{"status":"in_progress"}',
  '{"status":"not_run"}',
  '{"status":"something else"}',
  "{",
  null,
];

const open: Opened[] = [];
afterEach(() => {
  for (const opened of open.splice(0)) closeStore(opened);
});

const at = (milliseconds: number) => new Date(Date.UTC(2026, 0, 10) + milliseconds).toISOString();
const lower = (text: string) => text.normalize("NFC").toLowerCase();

/** `passed`, `partial`, `failed` or `none`, as the page draws a Session. */
function kindOf(json: string | null): "passed" | "partial" | "failed" | "notRun" | "none" {
  let value: { status?: string; gaps?: unknown[] };
  try {
    value = JSON.parse(json ?? "null") ?? {};
  } catch {
    value = {};
  }
  if (value.status === "failed") return "failed";
  if (value.status === "not_run") return "notRun";
  if (value.status !== "passed") return "none";
  return (value.gaps ?? []).length > 0 ? "partial" : "passed";
}

function world() {
  const opened = openStore();
  open.push(opened);
  const { store, db, directory } = opened;
  const [one, two] = ["one", "two"].map((name) => {
    const root = join(directory, name);
    mkdirSync(root);
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    return { id, root };
  }) as [{ id: string; root: string }, { id: string; root: string }];
  let serial = 0;
  /** A Session as stored, so spellings and statuses the write path would not keep exist. */
  const session = (
    files: string[],
    { verification = VERIFICATIONS[0]!, changes = [] as Change[], when = serial * 1_000, project = one } = {} as {
      verification?: string | null;
      changes?: Change[];
      when?: number;
      project?: typeof one;
    },
  ): string => {
    serial += 1;
    const result = store.finalizeSession({
      projectRoot: project.root,
      idempotencyKey: `k${serial}`,
      title: `Session ${serial}`,
      summary: "Synthetic.",
      changedFiles: ["seed.ts"],
      completedAt: at(when),
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    run(
      db,
      `UPDATE sessions SET changed_files_json = ?, changed_file_changes_json = ?, verification_json = ? WHERE id = ?`,
      JSON.stringify(files),
      JSON.stringify(changes),
      verification,
      result.session.id,
    );
    return result.session.id;
  };
  const answer = (query: HotspotQuery = {}): Answer => {
    const result = store.getHotspots({ timeZone: "UTC", ...query });
    if (result.outcome !== "hotspots") throw new Error(result.outcome);
    return result;
  };
  return { store, db, one, two, session, answer, current: () => settle(db, SESSION_PATHS) };
}

describe("the verification of a hotspot's Sessions", () => {
  it.each([1, 2, 3, 4])("equals the facts for files and folders, searched or not, in random history %i", (seed) => {
    let state = seed * 7_919;
    const next = (n: number) => (state = (state * 48_271) % 2_147_483_647) % n;
    const FILES = [
      "src/a.ts",
      "SRC/A.ts",
      "src/b.ts",
      "src/deep/a_b.ts",
      "docs/100%.md",
      "README.md",
      "caf\u00e9/x.ts",
    ];
    const { store, db, one, two, session, answer, current } = world();
    for (let i = 0; i < 60; i += 1) {
      const files = [...new Set(Array.from({ length: 1 + next(4) }, () => FILES[next(FILES.length)]!))];
      const id = session(next(12) === 0 ? [...files, ...Array.from({ length: 20 }, (_, n) => `wide/${n}`)] : files, {
        verification: VERIFICATIONS[next(VERIFICATIONS.length)]!,
        when: (next(40) - 20) * DAY + i,
        project: next(3) ? one : two,
      });
      if (next(8) === 0) store.setSessionVoid({ sessionId: id, voided: true, reason: "Synthetic." });
    }
    current();
    const rows = all<{ project_id: string; completed_at: string; files: string; verification: string | null }>(
      db,
      `SELECT project_id, completed_at, changed_files_json AS files, verification_json AS verification
       FROM sessions WHERE voided_at IS NULL`,
    ).map((row) => ({ ...row, files: JSON.parse(row.files) as string[] }));
    let partial = 0;
    let notRun = 0;
    for (const groupBy of ["file", "directory"] as const) {
      for (const q of [undefined, "A.TS", "src", "a_b", "%", "Cafe\u0301", "src\\deep", "nowhere"]) {
        for (const from of [FROM, "2026-01-08"]) {
          const groups = new Map<string, string[]>();
          for (const row of rows) {
            if (row.files.length > 20 || row.completed_at < `${from}T00:00:00.000Z`) continue;
            const keys = row.files.map(lower);
            const names = groupBy === "file" ? keys : keys.map((key) => key.split("/").slice(0, -1).join("/") || ".");
            for (const name of new Set(names)) {
              if (q !== undefined && !name.includes(lower(q.replaceAll("\\", "/")))) continue;
              const id = `${row.project_id} ${name}`;
              groups.set(id, [...(groups.get(id) ?? []), kindOf(row.verification)]);
            }
          }
          const count = (kinds: string[], kind: string) => kinds.filter((each) => each === kind).length;
          const got = answer({ groupBy, from, limit: 100, ...(q === undefined ? {} : { q }) }).items;
          partial += got.reduce((sum, item) => sum + item.partialCount!, 0);
          notRun += got.reduce((sum, item) => sum + item.notRunCount, 0);
          expect(
            new Map(
              got.map((item) => [
                `${item.projectId} ${lower(item.path)}`,
                {
                  passed: item.passedCount,
                  partial: item.partialCount,
                  failed: item.failedCount,
                  notRun: item.notRunCount,
                  none:
                    item.sessionCount - item.passedCount! - item.partialCount! - item.failedCount - item.notRunCount,
                },
              ]),
            ),
            `${groupBy} ${q} ${from}`,
          ).toEqual(
            new Map(
              [...groups].map(([id, kinds]) => [
                id,
                {
                  passed: count(kinds, "passed"),
                  partial: count(kinds, "partial"),
                  failed: count(kinds, "failed"),
                  notRun: count(kinds, "notRun"),
                  none: count(kinds, "none"),
                },
              ]),
            ),
          );
        }
      }
    }
    expect(partial).toBeGreaterThan(5);
    expect(notRun).toBeGreaterThan(5);
  });

  it("is told of each listed Session, a pass with gaps apart from a pass", () => {
    const { store, one, session, answer, current } = world();
    for (const verification of VERIFICATIONS.slice(0, 5)) session(["src/a.ts"], { verification });
    current();
    const expected = [
      { verificationStatus: "failed" },
      { verificationStatus: "failed" },
      { verificationStatus: "partial" },
      { verificationStatus: "passed" },
      { verificationStatus: "passed" },
    ];
    const picked = (items: ReadonlyArray<{ verificationStatus: string }>) =>
      items.map(({ verificationStatus }) => ({ verificationStatus }));
    for (const query of [{}, { from: FROM }, { from: FROM, groupBy: "directory" }] as HotspotQuery[]) {
      expect(picked(answer(query).items[0]!.recentSessions)).toEqual(expected);
    }
    const page = store.getHotspotSessions({ projectId: one.id, path: "src/a.ts" });
    expect(page.outcome === "hotspot_sessions" && picked(page.items)).toEqual(expected);
  });

  it("is not counted over all time, which the path index cannot tell", () => {
    const { session, answer, current } = world();
    session(["src/a.ts"], { verification: VERIFICATIONS[2]! });
    current();
    expect(answer().items[0]).not.toHaveProperty("passedCount");
    expect(answer().items[0]).not.toHaveProperty("partialCount");
    expect(answer({ from: FROM }).items[0]).toMatchObject({ passedCount: 0, partialCount: 1 });
  });
});

describe("what was done to a hotspot's file", () => {
  const changeIn = (files: string[], changes: unknown) => {
    const { store, db, one, session, answer, current } = world();
    const id = session(files);
    run(db, "UPDATE sessions SET changed_file_changes_json = ? WHERE id = ?", JSON.stringify(changes), id);
    current();
    const listed = answer({ from: FROM }).items.find((item) => lower(item.path) === lower(files[0]!));
    const page = store.getHotspotSessions({ projectId: one.id, path: files[0]! });
    if (page.outcome !== "hotspot_sessions") throw new Error(page.outcome);
    expect(page.items[0]!.change).toBe(listed!.recentSessions[0]!.change);
    return listed!.recentSessions[0]!.change;
  };

  it.each([
    ["added", ["a.ts"], [{ path: "a.ts", status: "added" }], "added"],
    ["modified", ["a.ts"], [{ path: "a.ts", status: "modified" }], "modified"],
    ["deleted", ["a.ts"], [{ path: "a.ts", status: "deleted" }], "deleted"],
    ["the new name", ["b.ts"], [{ path: "b.ts", previousPath: "a.ts", status: "renamed" }], "renamed"],
    ["the old name", ["a.ts", "b.ts"], [{ path: "b.ts", previousPath: "a.ts", status: "renamed" }], "renamed"],
    [
      "an old name used again",
      ["a.ts"],
      [
        { path: "b.ts", previousPath: "a.ts", status: "renamed" },
        { path: "A.ts", status: "added" },
      ],
      "added",
    ],
    [
      "its own spelling before another",
      ["a.ts"],
      [
        { path: "A.ts", status: "deleted" },
        { path: "a.ts", status: "added" },
      ],
      "added",
    ],
    ["another file only", ["a.ts"], [{ path: "b.ts", status: "added" }], undefined],
    ["an unknown kind", ["a.ts"], [{ path: "a.ts", status: "copied" }], undefined],
    ["no list", ["a.ts"], { path: "a.ts", status: "added" }, undefined],
    [
      "a list too long to read",
      ["a.ts"],
      [
        { path: "a.ts", status: "added" },
        { path: "x".repeat(70_000), status: "added" },
      ],
      undefined,
    ],
  ])("tells %s", (_, files, changes, expected) => {
    expect(changeIn(files, changes)).toBe(expected);
  });

  // The limit is on the stored bytes: a list of exactly that many is read, one more is not.
  it.each([
    [65_536, "added"],
    [65_537, undefined],
  ])("reads a change list of %i bytes as %s", (bytes, expected) => {
    const list = (padding: number) => [
      { path: "a.ts", status: "added" },
      { path: "x".repeat(padding), status: "added" },
    ];
    const changes = list(bytes - Buffer.byteLength(JSON.stringify(list(0))));
    expect(Buffer.byteLength(JSON.stringify(changes))).toBe(bytes);
    expect(changeIn(["a.ts"], changes)).toBe(expected);
  });

  it("is not told of a folder", () => {
    const { session, answer, current } = world();
    session(["src/a.ts"], { changes: [{ path: "src/a.ts", status: "added" }] });
    current();
    expect(answer({ from: FROM, groupBy: "directory" }).items[0]!.recentSessions[0]).not.toHaveProperty("change");
  });
});

describe("the search by file name", () => {
  it("still narrows when a direct reader names no period", () => {
    const { session, answer, current } = world();
    session(["src/a.ts", "src/b.ts"]);
    current();
    expect(answer({ q: "b.ts" }).items.map((item) => item.path)).toEqual(["src/b.ts"]);
  });

  it.each(["./src/deep", "/src/deep", ".//src//deep", "src\\\\deep", ".\\\\src\\\\deep"])(
    "reads %s as the path it names",
    (q) => {
      const { session, answer, current } = world();
      session(["src/deep/a.ts", "src/b.ts"]);
      current();
      expect(answer({ q, from: FROM }).items.map((item) => item.path)).toEqual(["src/deep/a.ts"]);
    },
  );

  // Lower-casing a capital sigma gives the final form or not by the letter after it, so both forms are one here.
  it.each(["ΟΔΟΣ", "οδος", "οδοσ"])("finds %s whichever sigma the stored key holds", (q) => {
    const { session, answer, current } = world();
    session(["docs/ΟΔΟΣ.ts", "ΟΔΟΣ/a.ts", "src/b.ts"]);
    current();
    for (const groupBy of ["file", "directory"] as const) {
      const found = answer({ q, from: FROM, groupBy }).items.map((item) => item.path);
      expect(found.sort(), groupBy).toEqual(groupBy === "file" ? ["docs/ΟΔΟΣ.ts", "ΟΔΟΣ/a.ts"] : ["ΟΔΟΣ"]);
    }
  });

  it.each([
    ["(二)", "docs/草稿（二）.md"],
    ["（二）", "docs/draft(二).md"],
    ["ＡＰＩ", "src/api.ts"],
    ["api", "docs/ＡＰＩ說明.md"],
    ["ｓｒｃ／ａ", "src/a.ts"],
    ["a b", "docs/a　b.md"],
    ["a＼b", "docs/a＼b.md"],
  ])("finds, for %s, the file %s", (q, file) => {
    const { session, answer, current } = world();
    session([file, "lib/other.ts"]);
    current();
    expect(answer({ q, from: FROM }).items.map((item) => item.path)).toEqual([file]);
  });

  it("needs a start date over REST", () => {
    expect(hotspotQuerySchema.safeParse({ q: "a" }).success).toBe(false);
    expect(hotspotQuerySchema.safeParse({ q: "a", from: FROM }).success).toBe(true);
    expect(hotspotQuerySchema.safeParse({ q: " " }).success).toBe(false);
  });

  it.skipIf(!vmStepsAvailable())("reads no more than the same period without it", () => {
    const { db, session, answer, current } = world();
    for (let i = 0; i < 200; i += 1) session([`src/f${i % 50}.ts`, `docs/g${i % 30}.md`], { when: i * 1_000 });
    current();
    const steps = (query: HotspotQuery) =>
      observeReads(db, () => answer(query)).reads.reduce((sum, read) => sum + read.vmSteps!, 0);
    for (const groupBy of ["file", "directory"] as const) {
      const whole = steps({ from: FROM, groupBy });
      for (const q of ["f7", "nowhere"]) expect(steps({ from: FROM, groupBy, q }), q).toBeLessThan(whole);
    }
  });
});
