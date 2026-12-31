// A version that cannot be read (#659): the row stays writable, and no older copy replaces what it says without a
// question. unreadable(v) => the database takes a new author, and v = {author: 1}.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import {
  parseVersionVector,
  standingOf,
  VERSIONED_TABLES,
  type ProjectDataExport,
  type VersionedTable,
} from "../../packages/core/src/index.js";
import { dropFirstCodes, readableVersionSql } from "../../packages/storage/src/row-versions.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { holdSessionContent } from "../../packages/storage/src/session-content-time.js";
import { importChoosing } from "../helpers/import-choices.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { oneRow } from "../helpers/one-row.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";
import { seed, SUBJECTS } from "./rt-p4-core/product.js";
import { base, blank, cleanup, fileOf, first, openPc, row, twin, type Pc } from "./rt-p4-core/world.js";

afterAll(cleanup);

const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

const [A, B, F] = ["AAAAAAAAAAA", "b-_9bbbbbbb", "~fffffffffff"];

/** The same numbers for the same seed, below `n`. */
function numbers(seed: number): (n: number) => number {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return (state >>> 8) % n;
  };
}

describe("which versions can be read", () => {
  const scratch = () => {
    const db = new DatabaseSync(":memory:");
    undo.push(() => db.close());
    const read = db.prepare(`SELECT ${readableVersionSql("vv")} AS readable FROM (SELECT ? AS vv)`);
    return (value: string | number | null | Uint8Array) => (read.get(value) as { readable: number }).readable;
  };

  it.each<[string | number | null | Uint8Array, 0 | 1]>([
    [`{"${A}":1}`, 1],
    [`{"${B}":999999999999999,"${A}":1,"${F}":2}`, 1],
    ['{"constructor":3}', 1],
    [null, 0],
    [5, 0],
    [new TextEncoder().encode(`{"${A}":1}`), 0],
    ["", 0],
    ["[]", 0],
    ["[1]", 0],
    ["{}", 0],
    ["null", 0],
    ["true", 0],
    ['"x"', 0],
    ["not JSON", 0],
    [`{"${A}":1`, 0],
    [`{"${A}":1,}`, 0],
    [`{${A}:1}`, 0],
    [`{"${A}": 1}`, 0],
    [` {"${A}":1}`, 0],
    [`{"${A}":1}\0`, 0],
    [`{"${A}":1}\n`, 0],
    [`{"${A}\\u0000more":1}`, 0],
    [`{"\\u0041AAAAAAAAAA":1}`, 0],
    [`{"${A}":0}`, 0],
    [`{"${A}":-1}`, 0],
    [`{"${A}":+1}`, 0],
    [`{"${A}":0x1}`, 0],
    [`{"${A}":01}`, 0],
    [`{"${A}":1.0}`, 0],
    [`{"${A}":1e2}`, 0],
    [`{"${A}":"7"}`, 0],
    [`{"${A}":true}`, 0],
    [`{"${A}":null}`, 0],
    [`{"${A}":{}}`, 0],
    [`{"${A}":1000000000000000}`, 0],
    [`{"${A}":99999999999999999999999}`, 0],
    [`{"${A}":1,"${A}":1}`, 0],
    ['{"x":1}', 0],
    [`{"${A}A":1}`, 0],
    [`{"~${F}":1}`, 0],
    ['{"é":1}', 0],
    ['{"éAAAAAAAAAA":1}', 0],
  ])("is one question in SQL and in the program: %j is %i", (text, expected) => {
    expect([scratch()(text), Number(parseVersionVector(text) !== undefined)]).toEqual([expected, expected]);
  });

  it("is one question for any text", () => {
    const readable = scratch();
    const next = numbers(659);
    const PIECES = [`"${A}"`, `"${B}"`, `"${F}"`, '"x"', "{", "}", "[", "]", ":", ",", "0", "1", "42", "-", ".", " "];
    const pieces = [...PIECES, "e3", "null", '"', "\\", "~", "_", "\0", "é", "9".repeat(15)];
    let read = 0;
    for (let round = 0; round < 40_000; round += 1) {
      const pairs = Array.from({ length: next(4) }, () => `${pieces[next(4)]}:${pieces[9 + next(4)]}`);
      const letters = [...`{${pairs.join(",")}}`];
      for (let hits = next(3); hits > 0; hits -= 1)
        letters.splice(next(letters.length + 1), next(3), ...(next(2) ? [pieces[next(pieces.length)]!] : []));
      const text = letters.join("");
      const expected = parseVersionVector(text) !== undefined;
      read += Number(expected);
      expect(readable(text), JSON.stringify(text)).toBe(Number(expected));
    }
    expect(read).toBeGreaterThan(1_000);
    expect(read).toBeLessThan(39_000);
  });
});

/** No JSON, JSON that is no version, and a version with one part that is none. */
const UNREADABLE = ["", "{broken", "[]", "{}", "null", '{"x":1}', `{"${A}":"7"}`];
const CODE = /^[\w-]{11}$/;

const authorOf = (db: DatabaseSync) => String(db.prepare("SELECT author FROM change_revisions").get()!.author);
const versionOf = (db: DatabaseSync, table: string, id: string) =>
  String(db.prepare(`SELECT vv FROM ${table} WHERE id = ?`).get(id)!.vv);
const spoil = (db: DatabaseSync, table: string, id: string, text: string) =>
  expect(db.prepare(`UPDATE ${table} SET vv = ? WHERE id = ?`).run(text, id).changes).toBe(1);

describe("a write to a row whose version cannot be read", () => {
  it.each(Object.keys(SUBJECTS))("goes on under a new author, and is counted from there: %s", (name) => {
    const subject = SUBJECTS[name]!;
    const pc = blank("A");
    const projects = seed(subject, pc, UNREADABLE.length);
    UNREADABLE.forEach((text, i) => {
      const p = projects[i]!;
      const owned =
        subject.table === "session_links"
          ? "t.session_id IN (SELECT id FROM sessions WHERE project_id = ?)"
          : "t.project_id = ?";
      p.row = String(pc.db.prepare(`SELECT t.id FROM ${subject.table} t WHERE ${owned}`).get(p.id)!.id);
      const says = () =>
        String(pc.db.prepare(`SELECT ${subject.says} AS says FROM ${subject.table} t WHERE t.id = ?`).get(p.row)!.says);
      const before = authorOf(pc.db);
      spoil(pc.db, subject.table, p.row, text);
      const said = says();
      subject.edit(pc, p, 1, said);
      expect(says(), text).not.toBe(said);
      const author = authorOf(pc.db);
      expect(author).toMatch(CODE);
      expect(author).not.toBe(before);
      expect(versionOf(pc.db, subject.table, p.row)).toBe(JSON.stringify({ [author]: 1 }));
      if (name === "candidates") return; // Decided once.
      subject.edit(pc, p, 2, says());
      expect(authorOf(pc.db)).toBe(author);
      expect(versionOf(pc.db, subject.table, p.row)).toBe(JSON.stringify({ [author]: 2 }));
    });
  });

  it.each(VERSIONED_TABLES)("leaves it as it is where nothing it counts was changed: %s", (table) => {
    const db = oneRow(table);
    undo.push(() => db.close());
    const author = authorOf(db);
    spoil(db, table, "row", "{broken");
    db.exec(`UPDATE ${table} SET id = id`);
    expect([versionOf(db, table, "row"), authorOf(db)]).toEqual(["{broken", author]);
  });

  it("takes an author for each of two rows that one statement changes", () => {
    const pc = first();
    pc.store.recordKnowledge(
      { projectRoot: pc.root, idempotencyKey: "k2", kind: "gotcha", title: "K 2", body: "Dry." },
      "agent",
    );
    pc.db.exec("UPDATE knowledge SET vv = '[]'");
    const counts = () =>
      pc.db
        .prepare("SELECT vv FROM knowledge ORDER BY rowid")
        .all()
        .map(({ vv }) => [...parseVersionVector(vv)!]);
    pc.db.exec("UPDATE knowledge SET title = title || ' again'");
    const [[one], [other]] = counts() as [[[string, number]], [[string, number]]];
    expect([one[1], other[1], new Set([one[0], other[0]]).size]).toEqual([1, 1, 2]);
    expect([one[0], other[0]]).toContain(authorOf(pc.db));
    pc.db.exec("UPDATE knowledge SET title = title || ' and again'");
    const total = counts().map((vector) => vector.reduce((sum, [, count]) => sum + count, 0));
    expect(total).toEqual([2, 2]);
  });

  it("takes one author when two processes change it, one after the other", () => {
    const pc = first();
    const other = openPc("A", pc.path, pc.projectId);
    const { id } = row(pc, "sessions", "idempotency_key = 'one'");
    spoil(pc.db, "sessions", id!, "{broken");
    pc.db.exec("BEGIN IMMEDIATE");
    pc.db.prepare("UPDATE sessions SET title = 'First' WHERE id = ?").run(id!);
    other.db.exec("PRAGMA busy_timeout = 0");
    const late = () => other.store.updateSessionTitle({ sessionId: id!, title: "Second" });
    expect(late).toThrow(/locked|busy/i);
    pc.db.exec("COMMIT");
    const author = authorOf(pc.db);
    late();
    expect(authorOf(other.db)).toBe(author);
    expect(versionOf(other.db, "sessions", id!)).toBe(JSON.stringify({ [author]: 2 }));
  });

  it("leaves nothing when it is taken back", () => {
    const pc = first();
    const { id } = row(pc, "sessions", "idempotency_key = 'one'");
    spoil(pc.db, "sessions", id!, "{broken");
    const author = authorOf(pc.db);
    pc.db.exec("BEGIN IMMEDIATE");
    pc.db.prepare("UPDATE sessions SET title = 'Never' WHERE id = ?").run(id!);
    pc.db.exec("ROLLBACK");
    expect([versionOf(pc.db, "sessions", id!), authorOf(pc.db)]).toEqual(["{broken", author]);
  });
});

describe("a change that no trigger of the Session sees", () => {
  const spoiled = (text: string) => {
    const pc = first();
    const id = row(pc, "sessions", "idempotency_key = 'one'").id!;
    const author = authorOf(pc.db);
    spoil(pc.db, "sessions", id, text);
    return { pc, id, author };
  };
  const renewed = (pc: Pc, id: string, before: string) => {
    expect(authorOf(pc.db)).not.toBe(before);
    expect(versionOf(pc.db, "sessions", id)).toBe(JSON.stringify({ [authorOf(pc.db)]: 1 }));
  };

  it.each(UNREADABLE)("goes on under a new author with a drawing: %j", (text) => {
    const { pc, id, author } = spoiled(text);
    pc.store.setDiagramVoid({ diagramId: row(pc, "session_diagrams").id!, voided: true, reason: "Wrong." });
    renewed(pc, id, author);
  });

  it.each(UNREADABLE)("goes on under a new author with a decision: %j", (text) => {
    const { pc, id, author } = spoiled(text);
    pc.db.exec("BEGIN IMMEDIATE");
    const settle = holdSessionContent(pc.db, id);
    pc.db.prepare("UPDATE session_decisions SET origin = 'user_requested' WHERE session_id = ?").run(id);
    settle("2030-01-01T00:00:00.000Z");
    pc.db.exec("COMMIT");
    renewed(pc, id, author);
  });

  it("takes one author where the text changed too", () => {
    const { pc, id } = spoiled("[]");
    pc.db.exec("BEGIN IMMEDIATE");
    const settle = holdSessionContent(pc.db, id);
    pc.db.prepare("UPDATE sessions SET title = 'Both' WHERE id = ?").run(id);
    const author = authorOf(pc.db);
    settle("2030-01-01T00:00:00.000Z");
    pc.db.exec("COMMIT");
    expect(authorOf(pc.db)).toBe(author);
    expect(versionOf(pc.db, "sessions", id)).toBe(JSON.stringify({ [author]: 1 }));
  });

  it.each(UNREADABLE)("goes on under a new author with a masking: %j", (text) => {
    const { pc, id, author } = spoiled(text);
    dropFirstCodes(pc.db, "sessions", { id });
    renewed(pc, id, author);
  });

  it("keeps the author with a masking of a version that can be read", () => {
    const { pc, id, author } = spoiled(`{"${F}":1}`);
    dropFirstCodes(pc.db, "sessions", { id });
    expect(authorOf(pc.db)).toBe(author);
    expect(versionOf(pc.db, "sessions", id)).toBe(JSON.stringify({ [author]: 1 }));
  });
});

it("is repaired by a write after the upgrade, which leaves every version as it is", () => {
  const pc = first();
  const id = row(pc, "sessions", "idempotency_key = 'one'").id!;
  undoSchemaMigration(pc.db, 98);
  spoil(pc.db, "sessions", id, "{broken");
  const write = () => pc.db.prepare("UPDATE sessions SET title = 'Written' WHERE id = ?").run(id);
  expect(write).toThrow(/malformed JSON/);
  const held = [versionOf(pc.db, "sessions", id), authorOf(pc.db)];
  applySchemaMigrations(pc.db, { timeHashes: null });
  expect([versionOf(pc.db, "sessions", id), authorOf(pc.db)]).toEqual(held);
  write();
  expect(versionOf(pc.db, "sessions", id)).toBe(JSON.stringify({ [authorOf(pc.db)]: 1 }));
});

const rename = (pc: Pc, title: string) =>
  pc.store.updateKnowledge({ projectRoot: pc.root, knowledgeId: row(pc, "knowledge").id!, title } as never, "agent");
const knowledge = (pc: Pc) => row(pc, "knowledge") as Record<"id" | "title" | "vv", string>;
const knowledgeOf = (pc: Pc, projectId: string) =>
  pc.db.prepare("SELECT id, vv FROM knowledge WHERE project_id = ? ORDER BY id").all(projectId);
type Take = Parameters<typeof importChoosing>[2];
/** One import of a file; what it asked about. */
function take(to: Pc, bundle: ProjectDataExport, choice: Take = "undecided", path: ImportPath = "bundle") {
  const input = importInputThrough(path, structuredClone(bundle), { strategy: "newer-wins" });
  const result = importChoosing(to.store, input, choice);
  to.store.updateProject(to.projectId, { status: "tracked" });
  return { changed: result.changed, asked: result.asked.map(({ table }) => table) };
}

describe.each(["{broken", "[]"])("two computers, one with a version that cannot be read (%s)", (text) => {
  it.each(IMPORT_PATHS)("ask before an older file replaces what was written since (%s)", (path) => {
    const a = first();
    const b = twin(a, "B");
    for (const title of ["r1", "r2", "r3"]) rename(a, title);
    take(b, fileOf(a));
    expect(knowledge(b).title).toBe("r3");
    spoil(a.db, "knowledge", knowledge(a).id, text);
    rename(a, "Repaired");
    expect(take(b, fileOf(a), "file", path).asked).toEqual(["knowledge"]);
    const old = fileOf(b);
    rename(a, "The newest, written after");
    expect(take(a, old, "undecided", path).asked).toEqual(["knowledge"]);
    expect(knowledge(a).title).toBe("The newest, written after");
  });

  it.each(IMPORT_PATHS)("ask before an old file replaces the row that was repaired (%s)", (path) => {
    const a = first();
    for (const title of ["r1", "r2", "r3"]) rename(a, title);
    const b = twin(a, "B");
    const old = fileOf(b);
    spoil(a.db, "knowledge", knowledge(a).id, text);
    rename(a, "Written after the damage");
    expect(take(a, old, "undecided", path).asked).toEqual(["knowledge"]);
    expect(knowledge(a).title).toBe("Written after the damage");
  });

  it.each(IMPORT_PATHS)(
    "count what a person keeps under a new author, and the other computer takes it (%s)",
    (path) => {
      const a = first();
      for (const title of ["r1", "r2"]) rename(a, title);
      const b = twin(a, "B");
      rename(b, "Of B");
      const theirs = fileOf(b);
      const before = authorOf(a.db);
      spoil(a.db, "knowledge", knowledge(a).id, text);
      expect(take(a, theirs, "local", path).asked).toEqual(["knowledge"]);
      const author = authorOf(a.db);
      expect(author).not.toBe(before);
      expect(parseVersionVector(knowledge(a).vv)!.get(author)).toBe(2);
      expect(standingOf(knowledge(a).vv, knowledge(b).vv)).toBe("newer");
      expect(take(a, theirs, "undecided", path)).toEqual({ changed: false, asked: [] });
      // What B had of A before the damage is not a later state of what A writes from now on.
      rename(a, "Of A, later");
      expect(take(a, fileOf(b), "undecided", path).asked).toEqual([]);
      expect(knowledge(a).title).toBe("Of A, later");
      expect(take(b, fileOf(a), "undecided", path).asked).toEqual([]);
      expect(knowledge(b).title).toBe("Of A, later");
    },
  );
});

describe.each(IMPORT_PATHS)("an import into rows whose version cannot be read (%s)", (path) => {
  const spoilAll = (pc: Pc) => {
    for (const table of VERSIONED_TABLES) pc.db.exec(`UPDATE ${table} SET vv = '{broken'`);
  };
  const vectors = (pc: Pc) =>
    VERSIONED_TABLES.flatMap((table) =>
      pc.db
        .prepare(`SELECT vv FROM ${table}`)
        .all()
        .map(({ vv }) => parseVersionVector(vv)),
    );

  it("joins alike rows under one new author, as its preview said, and writes nothing the next time", () => {
    const a = first();
    const b = twin(a, "B");
    spoilAll(b);
    const before = authorOf(b.db);
    const bundle = fileOf(a);
    const input = () => importInputThrough(path, structuredClone(bundle), { strategy: "newer-wins" });
    const preview = b.store.previewProjectDataImport(input());
    expect([preview.writesData, preview.conflictDetails, authorOf(b.db)]).toEqual([true, [], before]);
    const expectedPlanDigest = b.store.previewProjectDataImport(input()).planDigest;
    expect(expectedPlanDigest).toBe(preview.planDigest);
    b.store.importProjectData(
      importInputThrough(path, structuredClone(bundle), { strategy: "newer-wins", expectedPlanDigest }),
    );
    const author = authorOf(b.db);
    expect(author).not.toBe(before);
    expect(vectors(b).length).toBeGreaterThan(6);
    for (const vector of vectors(b)) expect(vector!.get(author)).toBe(1);
    expect(take(b, fileOf(a), "undecided", path)).toEqual({ changed: false, asked: [] });
  });

  it("puts a deleted project back in the same import, and takes one author for both", () => {
    const a = first();
    const b = twin(a, "B");
    const root = join(base, "kept");
    const kept = a.store.addProject("Kept", root).id;
    a.store.updateProject(kept, { status: "tracked" });
    a.store.recordKnowledge({ projectRoot: root, idempotencyKey: "k", kind: "gotcha", title: "K", body: "B" }, "agent");
    const both = a.store.exportProjectData({ projectIds: [a.projectId, kept] });
    take(b, both, "undecided", path);
    b.store.deleteProject(a.projectId, "Fictional");
    b.db.exec("UPDATE knowledge SET vv = '[]'");
    const before = authorOf(b.db);
    b.store.importProjectData(importInputThrough(path, both, { strategy: "newer-wins", takeBack: [a.projectId] }));
    const author = authorOf(b.db);
    expect(author).not.toBe(before);
    const { vv } = b.db.prepare("SELECT vv FROM knowledge WHERE project_id = ?").get(kept)!;
    expect(parseVersionVector(vv)!.get(author)).toBe(1);
    expect(knowledgeOf(b, a.projectId)).toEqual(knowledgeOf(a, a.projectId));
  });
});

describe("a file of rows whose version cannot be read", () => {
  it.each(UNREADABLE)("says one change by a code nobody has, and leaves the rows as they are: %j", (text) => {
    const a = first();
    for (const table of VERSIONED_TABLES) a.db.prepare(`UPDATE ${table} SET vv = ?`).run(text);
    const before = authorOf(a.db);
    const [one, other] = [fileOf(a), fileOf(a)];
    const said = (bundle: ProjectDataExport, table: VersionedTable) => bundle.tables[table]!.map(({ vv }) => vv);
    for (const table of VERSIONED_TABLES) {
      for (const vv of said(one, table)) {
        const [[code, count], ...more] = [...parseVersionVector(vv)!] as [[string, number]];
        expect([count, more, code === before]).toEqual([1, [], false]);
        expect(said(other, table)).not.toContain(vv);
      }
      for (const { vv } of a.db.prepare(`SELECT vv FROM ${table}`).all()) expect(vv).toBe(text);
    }
    expect(authorOf(a.db)).toBe(before);
    const b = blank("B");
    b.projectId = a.projectId;
    for (const path of IMPORT_PATHS) expect(take(b, one, "undecided", path).asked).toEqual([]);
    expect(knowledge(b).title).toBe(knowledge(a).title);
  });

  it("is asked about where the other computer had more of the counts that were lost", () => {
    const a = first();
    for (const title of ["r1", "r2"]) rename(a, title);
    const b = twin(a, "B");
    rename(b, "Of B");
    a.db.exec("UPDATE knowledge SET vv = '[]'");
    expect(take(b, fileOf(a)).asked).toEqual(["knowledge"]);
    expect(knowledge(b).title).toBe("Of B");
    expect(take(a, fileOf(b)).asked).toEqual(["knowledge"]);
    expect(knowledge(a).title).toBe("r2");
  });
});
