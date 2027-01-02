// What a path answer owes its caller around the reads it is made of (#659): one snapshot whatever is written meanwhile,
// the same answer to the same question while nothing changed, and an error, never "no path", when a read fails.
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { at, type Fixture, fixture } from "../helpers/repro-fixture.js";
import { settle } from "../helpers/session-paths-world.js";

/** Two Sessions joined through `old`, each in a project of its own; `next` waits to take its place. */
function relayed() {
  const f = fixture({ onDisk: true });
  const session = (key: string, day: number) =>
    f.finalize(f.project(key), key, { completedAt: at(day), files: [`src/${key}.ts`] });
  const [from, old, next, to] = [session("from", 1), session("old", 2), session("next", 3), session("to", 4)];
  for (const end of [from, to]) {
    f.store.linkSessions({ sessionId: old, relatedSessionId: end, relation: "related", linked: true }, "agent");
  }
  settle(f.db, SESSION_PATHS);
  return { f, old, next, from, to, query: { from: `session:${from}`, to: `session:${to}` } };
}

/** In one commit of another connection, as another process makes it: `old` is voided and `next` joins the two ends. */
function replaceRelay({ f, old, next, from, to }: ReturnType<typeof relayed>): void {
  const writer = new DatabaseSync(f.db.location()!);
  try {
    writer.exec("BEGIN IMMEDIATE");
    writer.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at(9), old);
    const link = writer.prepare(
      `INSERT INTO session_links (id, session_id, related_session_id, relation, source, created_at)
       VALUES (?, ?, ?, 'related', 'web', ?)`,
    );
    for (const end of [from, to]) link.run(`link-${end}`, next, end, at(9));
    writer.exec("COMMIT");
  } finally {
    writer.close();
  }
}

/** `old` joins the two ends again. */
function restoreRelay({ f, old, next }: ReturnType<typeof relayed>): void {
  f.db.prepare("UPDATE sessions SET voided_at = NULL WHERE id = ?").run(old);
  f.db.prepare("DELETE FROM session_links WHERE session_id = ?").run(next);
  settle(f.db, SESSION_PATHS);
}

/** What `read` does with `prepare` of the fixture's connection replaced: `at` gets each statement and its place. */
function withStatements<T>(f: Fixture, at: (statement: StatementSync, place: number) => void, read: () => T): T {
  const prepare = f.db.prepare;
  let place = 0;
  f.db.prepare = (sql: string) => {
    const statement = prepare.call(f.db, sql);
    at(statement, (place += 1));
    return statement;
  };
  try {
    return read();
  } finally {
    f.db.prepare = prepare;
  }
}

function statementsOf(world: ReturnType<typeof relayed>): number {
  let count = 0;
  withStatements(
    world.f,
    (_, place) => (count = place),
    () => world.f.store.getGraphPath(world.query),
  );
  return count;
}

describe("the reads of a path answer", () => {
  it("are of one snapshot, whichever two of them another connection commits between", () => {
    const world = relayed();
    const { f, old, next, query } = world;
    const count = statementsOf(world);
    const relays = new Set<string>();
    for (let place = 1; place <= count; place += 1) {
      const before = f.store.getGraphPath(query);
      expect(before).toMatchObject({ found: true, steps: [{ to: { id: `session:${old}` } }, {}] });
      const during = withStatements(
        f,
        (_, now) => {
          if (now === place) replaceRelay(world);
        },
        () => f.store.getGraphPath(query),
      );
      const after = f.store.getGraphPath(query);
      expect(after).toMatchObject({ found: true, steps: [{ to: { id: `session:${next}` } }, {}] });
      expect([before, after], `a commit before statement ${place}`).toContainEqual(during);
      relays.add(JSON.stringify(during) === JSON.stringify(before) ? "before" : "after");
      restoreRelay(world);
    }
    // The commit fell between two reads of a search, not only ahead of the first.
    expect(relays).toContain("before");
  });

  it("give the same question the same answer to the byte, and the new facts once they are there", () => {
    const world = relayed();
    const { f, next, query } = world;
    const ask = () => JSON.stringify(f.store.getGraphPath(query));
    const first = ask();
    expect(ask()).toBe(first);
    replaceRelay(world);
    const changed = ask();
    expect(changed).not.toBe(first);
    expect(changed).toContain(next);
    expect(ask()).toBe(changed);
  });

  it("end in the error of the one that fails, whichever it is, and leave the store able to answer", () => {
    const world = relayed();
    const { f, query } = world;
    const whole = f.store.getGraphPath(query);
    const count = statementsOf(world);
    expect(count).toBeGreaterThan(5);
    const failure = new Error("disk I/O error");
    const fail = () => {
      throw failure;
    };
    for (let place = 1; place <= count; place += 1) {
      const ask = () =>
        withStatements(
          f,
          (statement, now) => {
            if (now === place) Object.assign(statement, { get: fail, all: fail, iterate: fail, run: fail });
          },
          () => f.store.getGraphPath(query),
        );
      expect(ask, `statement ${place} of ${count}`).toThrow(failure);
      expect(f.db.isTransaction).toBe(false);
      expect(f.store.getGraphPath(query)).toEqual(whole);
    }
  });
});
