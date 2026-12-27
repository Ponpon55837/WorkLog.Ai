import { readdirSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { expectOpenSessions } from "../helpers/open-sessions.js";
import { copySample } from "../helpers/sample-copy.js";

const SAMPLES = join(import.meta.dirname, "../fixtures/upgrade");
const TIME = "2026-01-01T00:00:00.000Z";
const LATER = "2026-01-02T00:00:00.000Z";

const stores: WorkIntelligenceStore[] = [];
afterEach(() => {
  for (const store of stores.splice(0)) store.close();
});

function opened(path: string): DatabaseSync {
  const store = new WorkIntelligenceStore(path);
  stores.push(store);
  return (store as unknown as { db: DatabaseSync }).db;
}

describe("the Sessions with an open decision or item (migration 86)", () => {
  const samples = readdirSync(SAMPLES).filter((name) => name.endsWith(".sqlite"));

  it("are filled in by the upgrade of every release", { timeout: 120_000 }, () => {
    expect(samples.length).toBeGreaterThan(10);
    for (const sample of samples) {
      const db = opened(copySample(join(SAMPLES, sample)).databasePath);
      expect(expectOpenSessions(db, sample), sample).toBeGreaterThan(0);
    }
  });

  it("follow each write that opens or settles a record, and each that moves, voids, restores or deletes a Session", () => {
    const db = opened(":memory:");
    db.exec(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
        VALUES ('p', 'P', '/p', 'tracked', '${TIME}', '${TIME}'), ('q', 'Q', '/q', 'tracked', '${TIME}', '${TIME}');
      INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at)
        VALUES ('s', 'p', 's', 't', 's', 'finalized', '${TIME}', '${TIME}')`);
    const decision = (id: string, position: number) =>
      `INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
       VALUES ('${id}', 's', 'p', ${position}, 'd', 'agent_autonomous', 'pending')`;
    const item = `INSERT INTO outstanding_items (id, source_session_id, project_id, position, text, status, created_at, updated_at)
      VALUES ('i', 's', 'p', 0, 'i', 'pending', '${TIME}', '${TIME}')`;
    /** Each write, with the rows there are after it. */
    const writes: Array<[string, number]> = [
      [decision("d", 0), 1],
      [item, 2],
      [decision("e", 1), 2],
      ["UPDATE session_decisions SET review_status = 'confirmed' WHERE id = 'd'", 2],
      [`UPDATE session_decisions SET retired_at = '${LATER}' WHERE id = 'e'`, 1],
      ["UPDATE session_decisions SET retired_at = NULL WHERE id = 'e'", 2],
      ["UPDATE session_decisions SET origin = 'user_requested' WHERE id = 'e'", 1],
      ["UPDATE session_decisions SET review_status = 'pending' WHERE id = 'd'", 2],
      ["UPDATE outstanding_items SET status = 'completed' WHERE id = 'i'", 1],
      ["UPDATE outstanding_items SET status = 'pending' WHERE id = 'i'", 2],
      [`UPDATE sessions SET voided_at = '${LATER}' WHERE id = 's'`, 0],
      ["UPDATE outstanding_items SET text = 'j' WHERE id = 'i'", 0],
      ["UPDATE sessions SET voided_at = NULL WHERE id = 's'", 2],
      [`UPDATE sessions SET completed_at = '${LATER}' WHERE id = 's'`, 2],
      ["UPDATE sessions SET project_id = 'q' WHERE id = 's'", 2],
      ["DELETE FROM session_decisions WHERE id = 'd'", 1],
      ["DELETE FROM sessions WHERE id = 's'", 0],
    ];
    for (const [write, rows] of writes) {
      db.exec(write);
      expect(expectOpenSessions(db, write), write).toBe(rows);
    }
  });

  it("say when a record last joined, which a write that opens none leaves alone", () => {
    const db = opened(":memory:");
    db.exec(`INSERT INTO projects (id, name, root_path, status, created_at, updated_at)
        VALUES ('p', 'P', '/p', 'tracked', '${TIME}', '${TIME}');
      INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at)
        VALUES ('s', 'p', 's', 't', 's', 'finalized', '${TIME}', '${TIME}')`);
    const add = db.prepare(`INSERT INTO outstanding_items
        (id, source_session_id, project_id, position, text, status, created_at, updated_at)
      VALUES (?, 's', 'p', ?, 'i', 'pending', '${TIME}', '${TIME}')`);
    const joined = () =>
      (db.prepare("SELECT joined_revision AS at FROM open_sessions").get() as { at: number } | undefined)?.at;
    add.run("a", 0);
    const first = joined()!;
    add.run("b", 1);
    const second = joined()!;
    expect(second).toBeGreaterThan(first);
    db.exec(`UPDATE outstanding_items SET updated_at = '${LATER}' WHERE id = 'a';
      UPDATE sessions SET title = 'other' WHERE id = 's';
      UPDATE outstanding_items SET status = 'completed' WHERE id = 'a'`);
    expect(joined()).toBe(second);
    db.exec("UPDATE outstanding_items SET status = 'pending' WHERE id = 'a'");
    expect(joined()).toBeGreaterThan(second);
  });
});
