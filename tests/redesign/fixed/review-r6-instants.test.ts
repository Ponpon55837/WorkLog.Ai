// Reproductions of the r6 red-team point K (review-r6.md, r6b): the key times had three parsers. Import read years 0 to
// 99 as 1900 to 1999 and refused its own export; migration 55 converted with SQLite's strftime (which rounds `.1239` up
// and reads `-000001-…` as year -1 without padding) and left a value it could not read in place.
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { applySchemaMigrations } from "../../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../../packages/storage/src/store.js";
import { undoMigrationsAfter } from "../../helpers/schema-migration-fixture.js";
import { fixture } from "../../helpers/repro-fixture.js";

const others: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of others.splice(0)) store.close();
});

function freshStore(): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(":memory:");
  others.push(store);
  return { store, db: (store as unknown as { db: DatabaseSync }).db };
}

const completedAt = (db: DatabaseSync, id: string) =>
  (db.prepare("SELECT completed_at FROM sessions WHERE id = ?").get(id) as { completed_at: string }).completed_at;

function upgrade(db: DatabaseSync): void {
  db.exec("BEGIN IMMEDIATE");
  try {
    applySchemaMigrations(db);
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

describe("review r6 K: one contract for key times", () => {
  it("review r6 K: Sessions completed in years 0050 and 0000 are imported again by the build that exported them", () => {
    const f = fixture();
    const owner = f.project("ancient");
    const fifty = f.finalize(owner, "fifty", { completedAt: "0050-06-15T00:00:00.000Z", files: [] });
    const zero = f.finalize(owner, "zero", { completedAt: "0000-01-01T00:00:00.000Z", files: [] });
    const bundle = f.store.exportProjectData({ type: "all" });
    const target = freshStore();
    expect(() => target.store.importProjectData({ bundle })).not.toThrow();
    expect(completedAt(target.db, fifty)).toBe("0050-06-15T00:00:00.000Z");
    expect(completedAt(target.db, zero)).toBe("0000-01-01T00:00:00.000Z");
  });

  it("review r6 K: an upgrade and an import store the same value for .1239 and for the year -1 form", () => {
    const f = fixture();
    const owner = f.project("legacy");
    const fraction = f.finalize(owner, "fraction", { completedAt: "2026-01-01T00:00:00.000Z", files: [] });
    // What 1.7 stored for `0000-01-01T00:00:00+01:00`: JavaScript's expanded year.
    const expanded = f.finalize(owner, "expanded", { completedAt: "2026-01-02T00:00:00.000Z", files: [] });
    const legacy = { [fraction]: "2026-01-01T00:00:00.1239Z", [expanded]: "-000001-12-31T23:00:00.000Z" };
    const bundle = f.store.exportProjectData({ type: "all" });
    for (const row of bundle.tables.sessions) row.completed_at = legacy[String(row.id)] ?? row.completed_at;

    undoMigrationsAfter(f.db, 54);
    const set = f.db.prepare("UPDATE sessions SET completed_at = ? WHERE id = ?");
    for (const [id, value] of Object.entries(legacy)) set.run(value, id);
    upgrade(f.db);

    const target = freshStore();
    expect(() => target.store.importProjectData({ bundle })).not.toThrow();
    for (const db of [f.db, target.db]) {
      expect(completedAt(db, fraction)).toBe("2026-01-01T00:00:00.123Z");
      expect(completedAt(db, expanded)).toBe("0000-01-01T00:00:00.000Z");
    }
  });

  it("review r6 K: an upgrade meeting a key time no writer produced stops, names the row and changes nothing", () => {
    const f = fixture();
    const owner = f.project("edited");
    const edited = f.finalize(owner, "edited", { completedAt: "2026-01-01T00:00:00.000Z", files: [] });
    undoMigrationsAfter(f.db, 54);
    f.db.prepare("UPDATE sessions SET completed_at = 'last tuesday' WHERE id = ?").run(edited);

    expect(() => upgrade(f.db)).toThrow(new RegExp(`sessions.*${edited}.*completed_at.*last tuesday`, "s"));
    expect(completedAt(f.db, edited)).toBe("last tuesday");
    expect(f.db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get()).toEqual({ version: 54 });
  });
});
