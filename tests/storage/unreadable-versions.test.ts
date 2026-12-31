// A version that cannot be read (#659): the row stays writable, and no older copy replaces what it says without a
// question. unreadable(v) => the database takes a new author, and v = {author: 1}.
import { DatabaseSync } from "node:sqlite";
import { afterAll, afterEach, describe, expect, it } from "vitest";
import { parseVersionVector, VERSIONED_TABLES } from "../../packages/core/src/index.js";
import { dropFirstCodes, readableVersionSql } from "../../packages/storage/src/row-versions.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { holdSessionContent } from "../../packages/storage/src/session-content-time.js";
import { oneRow } from "../helpers/one-row.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";
import { seed, SUBJECTS } from "./rt-p4-core/product.js";
import { blank, cleanup, first, openPc, row, type Pc } from "./rt-p4-core/world.js";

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
