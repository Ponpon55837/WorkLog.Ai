import { createHash } from "node:crypto";
import { copyFileSync, readFileSync, rmSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { SESSION_COLUMN_CLASSES } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { World, type Step } from "../helpers/two-computer-world.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const fixtures = join(dirname(fileURLToPath(import.meta.url)), "../fixtures/upgrade");
const directories: string[] = [];
const worlds: World[] = [];
const BASE: Step[] = [
  ["A", -800, "create", "s1"],
  ["A", -799, "create", "s2"],
  ["A", -700, "export", "base"],
  ["B", -690, "import", "base"],
];

interface Operation {
  name: string;
  moves: boolean;
  before?: Step[];
  step: Step;
  empty?: boolean;
}

const OPERATIONS: Operation[] = [
  { name: "summary edited here", step: ["B", 60, "edit", "s1", "summary", "Corrected."], moves: true },
  { name: "title edited here", step: ["B", 60, "edit", "s1", "title", "Renamed."], moves: true },
  { name: "work summary edited here", step: ["B", 60, "edit", "s1", "outcomes", ["Other."]], moves: true },
  { name: "a link only", step: ["B", 60, "link", "s1", "s2"], moves: false },
  { name: "Evidence only", step: ["B", 60, "evidence", "s1"], moves: false },
  { name: "another Session edited", step: ["B", 60, "edit", "s2", "summary", "Corrected."], moves: false },
  { name: "voided", step: ["B", 60, "void", "s1"], moves: true },
  { name: "restored", before: [["B", 50, "void", "s1"]], step: ["B", 60, "restore", "s1"], moves: true },
  { name: "the same content imported", step: ["B", 60, "import", "base"], moves: false },
  {
    name: "a changed summary imported",
    before: [
      ["A", 40, "edit", "s1", "summary", "Corrected."],
      ["A", 50, "export", "f"],
    ],
    step: ["B", 60, "import", "f"],
    moves: true,
  },
  {
    name: "a link alone imported",
    before: [
      ["A", 40, "link", "s1", "s2"],
      ["A", 50, "export", "f"],
    ],
    step: ["B", 60, "import", "f"],
    moves: false,
  },
  {
    name: "an old secret masked",
    before: [["B", 30, "oldSecret", "s1"]],
    step: ["B", 60, "mask", "s1"],
    moves: true,
  },
  {
    name: "edited twice in one millisecond",
    before: [["B", 60, "edit", "s1", "summary", "First."]],
    step: ["B", 60, "edit", "s1", "summary", "Corrected."],
    moves: true,
  },
  {
    name: "imported where it was never held",
    empty: true,
    before: [
      ["A", -800, "create", "s1"],
      ["A", -50, "export", "f"],
    ],
    step: ["B", 60, "import", "f"],
    moves: true,
  },
];

function world(): World {
  const made = new World();
  worlds.push(made);
  return made;
}

function contentSeq(subject: World, on: string, source: string): number | undefined {
  const row = subject.db(on).prepare("SELECT content_seq FROM sessions WHERE id = ?").get(subject.id(source));
  return (row as { content_seq: number } | undefined)?.content_seq;
}

function revision(db: DatabaseSync): number {
  return (db.prepare("SELECT data_revision AS n FROM change_revisions").get() as { n: number }).n;
}

function temporary(): string {
  const directory = makeTemporaryDirectory("wi-content-seq-");
  directories.push(directory);
  return join(directory, "work.db");
}

function reopenedUnchanged(path: string): void {
  const digest = () => createHash("sha256").update(readFileSync(path)).digest("hex");
  const before = digest();
  new WorkIntelligenceStore(path).close();
  expect(digest()).toBe(before);
}

function expectUnstamped(path: string): void {
  const db = new DatabaseSync(path);
  try {
    const rows = db.prepare("SELECT COUNT(*) AS n, MAX(content_seq) AS highest FROM sessions").get() as {
      n: number;
      highest: number;
    };
    expect(rows.n).toBeGreaterThan(0);
    expect(rows.highest).toBe(0);
    expect(
      db.prepare("SELECT COUNT(*) AS n FROM report_synthesis_requests WHERE read_revision IS NOT NULL").get(),
    ).toEqual({ n: 0 });
  } finally {
    db.close();
  }
}

afterEach(() => {
  for (const made of worlds.splice(0)) made.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("the content sequence of a Session", () => {
  it("has a class for every column of sessions and no class without a column", () => {
    const store = new WorkIntelligenceStore(":memory:");
    const columns = store.databaseHandle.prepare("SELECT name FROM pragma_table_info('sessions')").all() as Array<{
      name: string;
    }>;
    store.close();
    expect(Object.keys(SESSION_COLUMN_CLASSES).sort()).toEqual(columns.map(({ name }) => name).sort());
  });

  it.each(OPERATIONS)("$name: moves=$moves", ({ before = [], step, moves, empty }) => {
    const subject = world()
      .run(empty ? [] : BASE)
      .run(before);
    const was = empty ? undefined : contentSeq(subject, "B", "s1");
    subject.run([step]);
    const is = contentSeq(subject, "B", "s1");
    if (moves) expect(is).toBeGreaterThan(was ?? 0);
    else expect(is).toBe(was);
  });

  it("returns with a restored backup to the value the row had then", () => {
    const subject = world().run(BASE);
    subject.run([["B", 40, "backup", "k"]]);
    const was = contentSeq(subject, "B", "s1");
    subject.run([["B", 50, "edit", "s1", "summary", "After the backup."]]);
    expect(contentSeq(subject, "B", "s1")).toBeGreaterThan(was!);
    subject.run([["B", 60, "restoreBackup", "k"]]);
    expect(contentSeq(subject, "B", "s1")).toBe(was);
  });

  it("is written with the other stamp, moving the counter once, and only by the database", () => {
    const subject = world().run(BASE);
    const db = subject.db("B");
    const before = revision(db);
    db.prepare("UPDATE sessions SET summary = 'Direct.' WHERE id = ?").run(subject.id("s1"));
    expect(revision(db)).toBe(before + 1);
    expect(contentSeq(subject, "B", "s1")).toBe(before + 1);
    expect(() => db.prepare("UPDATE sessions SET content_seq = 1 WHERE id = ?").run(subject.id("s1"))).toThrow(
      "content_seq is assigned by the database",
    );
  });

  it("starts at 0 for the rows of a released database and a second opening writes nothing", () => {
    const path = temporary();
    copyFileSync(join(fixtures, "schema-46.sqlite"), path);
    new WorkIntelligenceStore(path).close();
    expectUnstamped(path);
    reopenedUnchanged(path);
  });

  it("starts at 0 on upgrade from schema 76 and then moves", () => {
    const path = temporary();
    copyFileSync(join(fixtures, "schema-46.sqlite"), path);
    new WorkIntelligenceStore(path).close();
    const older = new DatabaseSync(path);
    undoMigrationsAfter(older, 76);
    older.close();
    new WorkIntelligenceStore(path).close();
    expectUnstamped(path);
    reopenedUnchanged(path);
    const db = new DatabaseSync(path);
    db.exec("UPDATE sessions SET summary = summary || ' more'");
    expect(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE content_seq = 0").get()).toEqual({ n: 0 });
    db.close();
  });
});
