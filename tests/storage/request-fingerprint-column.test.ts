/*
 * `sessions.request_fingerprint` is what a repeat of a call to this database is compared with: an upgrade fills nothing
 * in, an export does not carry it, and an import neither writes it nor clears the one this database holds.
 */
import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it } from "vitest";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";
import { countedUp } from "../helpers/row-versions.js";

const LOCAL = "f".repeat(64);
const FILE = "0".repeat(64);
const LATER = "2999-01-01T00:00:00.000Z";

const fingerprintOf = (db: DatabaseSync, id: string) =>
  (db.prepare("SELECT request_fingerprint AS f FROM sessions WHERE id = ?").get(id) as { f: string | null }).f;

function recorded(f: Fixture, name: string) {
  const owner = f.project(name);
  const id = f.finalize(owner, "one", { completedAt: at(1), files: ["src/a.ts"] });
  f.db.prepare("UPDATE sessions SET request_fingerprint = ? WHERE id = ?").run(LOCAL, id);
  return { owner, id };
}

describe("the request fingerprint column", () => {
  it("is NULL on a row that was there before the upgrade", () => {
    const f = fixture();
    const { id } = recorded(f, "a");
    undoSchemaMigration(f.db, 99);
    undoSchemaMigration(f.db, 98);
    undoSchemaMigration(f.db, 97);
    undoSchemaMigration(f.db, 96);
    undoSchemaMigration(f.db, 94);
    undoSchemaMigration(f.db, 91);
    undoSchemaMigration(f.db, 85);
    undoSchemaMigration(f.db, 84);
    undoSchemaMigration(f.db, 76);
    undoSchemaMigration(f.db, 71);

    applySchemaMigrations(f.db, { timeHashes: null });

    expect(fingerprintOf(f.db, id)).toBeNull();
    const guard = f.db.prepare("SELECT sql FROM sqlite_master WHERE name = 'trg_stamp_sessions_alone'").get() as {
      sql: string;
    };
    expect(guard.sql).toContain("NEW.request_fingerprint IS OLD.request_fingerprint");
  });

  it("is not exported, and a file that carries one is refused", () => {
    const f = fixture();
    const { owner } = recorded(f, "a");
    const bundle = f.store.exportProjectData({ projectIds: [owner.id] });
    expect(JSON.stringify(bundle)).not.toContain("request_fingerprint");
    expect(JSON.stringify(bundle)).not.toContain(LOCAL);

    const target = fixture();
    const there = target.project("a");
    bundle.tables.sessions[0] = { ...bundle.tables.sessions[0]!, request_fingerprint: FILE };
    const load = () =>
      target.store.importProjectData({
        bundle,
        remap: [{ from: owner.root, to: there.root }],
        strategy: "newer-wins",
      } as never);

    expect(load).toThrow(/supported columns/);
    expect(target.db.prepare("SELECT COUNT(*) AS n FROM sessions").get()).toEqual({ n: 0 });
  });

  it("keeps this database's value when a newer file row updates the record", () => {
    const f = fixture();
    const { owner, id } = recorded(f, "a");
    const bundle = f.store.exportProjectData({ projectIds: [owner.id] });
    bundle.tables.sessions[0] = {
      ...bundle.tables.sessions[0]!,
      title: "Fictional newer title",
      updated_at: LATER,
      content_updated_at: LATER,
      vv: countedUp(bundle.tables.sessions[0]!),
    };

    f.store.importProjectData({ bundle, strategy: "newer-wins" } as never);

    expect(f.store.getSessionById(id)!.title).toBe("Fictional newer title");
    expect(fingerprintOf(f.db, id)).toBe(LOCAL);
    expect(f.store.getSessionById(id)).not.toHaveProperty("requestFingerprint");
  });
});
