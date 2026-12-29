// The notes of an import are written in one go, each as the event a single write makes. Synthetic data only.
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { insertEvent, insertServerFacts, serverFact } from "../../packages/storage/src/server-facts.js";
import { noteReplacedValues, sessionsBeforeImport } from "../../packages/storage/src/project-data-overwritten.js";
import { ExchangedRecord } from "../helpers/exchanged-record.js";

const LATER = "2031-02-01T00:00:00.000Z";

const worlds: ExchangedRecord[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const world of worlds.splice(0)) world.close();
});
function world() {
  const made = new ExchangedRecord(["one"]);
  worlds.push(made);
  return { made, db: made.computers[0]!.db, sessionId: made.sessionId };
}

const eventsOf = (db: DatabaseSync) =>
  db.prepare("SELECT * FROM work_events WHERE type = 'note' AND occurred_at = ? ORDER BY rowid").all(LATER);

/** The statements that wrote work events while `run` ran, one for each time they ran. */
function eventWrites(db: DatabaseSync, run: () => void): string[] {
  const writes: string[] = [];
  const prepare = db.prepare.bind(db);
  vi.spyOn(db, "prepare").mockImplementation((sql) => {
    const statement = prepare(sql);
    if (!/^\s*INSERT INTO work_events/.test(sql)) return statement;
    const write = statement.run.bind(statement) as (...values: unknown[]) => ReturnType<typeof statement.run>;
    statement.run = (...values: unknown[]) => {
      writes.push(sql);
      return write(...values);
    };
    return statement;
  });
  run();
  return writes;
}

describe("the notes of an import", () => {
  it("are one write, however many values it replaced", () => {
    const { made, db, sessionId } = world();
    made.finish(made.computers[0]!, { title: "Done", commitSha: "a1".repeat(20), branch: "main" });
    const before = sessionsBeforeImport(db, [sessionId]);
    db.prepare("UPDATE sessions SET title = 'New', started_at = ?, completed_at = ?, git_branch = 'new'").run(
      LATER,
      LATER,
    );
    expect(eventWrites(db, () => noteReplacedValues(db, before, LATER))).toHaveLength(1);
    expect(eventsOf(db).map(({ details_json }) => JSON.parse(String(details_json)).field)).toEqual([
      "title",
      "completedAt",
      "startedAt",
      "git",
    ]);
  });

  it("are the events a single write makes", () => {
    const { db, sessionId } = world();
    const events = [
      {
        type: "note" as const,
        summary: 'Quoted "words"\n\u0000 😀',
        details: { field: "title", previous: "\ud800 '", n: 1 },
      },
      { type: "note" as const, summary: "", details: { field: "git", previous: null }, occurredAt: LATER },
    ].map(serverFact);
    const ownColumns = () => eventsOf(db).map(({ id: _id, ...columns }) => columns);
    for (const event of events) insertEvent(db, sessionId, event, LATER);
    const single = ownColumns();
    db.exec("DELETE FROM work_events");
    insertServerFacts(
      db,
      events.map((fact) => ({ sessionId, fact })),
      LATER,
    );
    expect(ownColumns()).toEqual(single);
    expect(single.map(({ origin }) => origin)).toEqual(["server", "server"]);
  });

  it.each([0, 1, 5_000, 5_001])("are all written, in order: %i of them", (count) => {
    const { db, sessionId } = world();
    const facts = Array.from({ length: count }, (_, n) => ({
      sessionId,
      fact: serverFact({ type: "note", summary: `Note ${n}`, details: { n } }),
    }));
    const writes = eventWrites(db, () => insertServerFacts(db, facts, LATER));
    expect(writes).toHaveLength(Math.ceil(count / 5_000));
    expect(eventsOf(db).map(({ summary }) => summary)).toEqual(facts.map(({ fact }) => fact.summary));
  });
});
