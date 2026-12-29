// Migration 93 on a database of 1.7 (schema 46): what a key means where files of other computers came in before keys
// were kept apart, and nothing at all where none did.
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { copySample, type SampleCopy } from "../helpers/sample-copy.js";
import { undoSchemaMigration } from "../helpers/schema-migration-fixture.js";

const SAMPLE = resolve(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite");
const undo: Array<() => void> = [];
afterEach(() => {
  for (const step of undo.splice(0).reverse()) step();
});

type Row = Record<string, string | number | null>;

function open(sample: SampleCopy): { store: WorkIntelligenceStore; db: DatabaseSync } {
  const store = new WorkIntelligenceStore(sample.databasePath, {
    backup: { directory: join(sample.directory, "backups") },
  });
  undo.push(() => store.close());
  return { store, db: store.databaseHandle };
}

/** The sample as a database that took `added` Sessions from files, one audit row for each. */
function imported(...added: number[]): SampleCopy {
  const sample = copySample(SAMPLE);
  const db = new DatabaseSync(sample.databasePath);
  const audit = db.prepare(`INSERT INTO project_data_import_audits
    VALUES (?, 'digest', '2026-01-01T00:00:00.000Z', ?, '{}', '{}', '[]')`);
  for (const [index, sessions] of added.entries()) audit.run(`audit-${index}`, JSON.stringify({ sessions }));
  db.close();
  return sample;
}

/** The rows without their counts, which each database gives under its own code. */
const uncounted = (rows: Row[]) => rows.map(({ vv: _counts, ...row }): Row => row);
const sessionsOf = (db: DatabaseSync) => uncounted(db.prepare("SELECT * FROM sessions ORDER BY id").all() as Row[]);

/** The sample upgraded, with no import in it. */
const untouched = () => sessionsOf(open(imported()).db);

describe("migration 93", () => {
  it.each([[], [0], [0, 0]])("changes no key where the imports added no Session (%j)", (...added) => {
    const before = new DatabaseSync(SAMPLE, { readOnly: true });
    undo.push(() => before.close());
    const keys = before.prepare("SELECT id, idempotency_key FROM sessions ORDER BY id").all();
    const rows = sessionsOf(open(imported(...added)).db);
    expect(rows.map(({ id, idempotency_key }) => ({ id, idempotency_key }))).toEqual(keys);
    expect(rows.every((row) => row.first_idempotency_key === null)).toBe(true);
  });

  it("gives every Session of a database that imported some its address, and changes nothing else of a row", () => {
    const rows = sessionsOf(open(imported(0, 2)).db);
    expect(rows).toHaveLength(6);
    expect(rows).toEqual(
      untouched().map((row) => ({
        ...row,
        idempotency_key: `record:${row.id}`,
        first_idempotency_key: row.idempotency_key,
      })),
    );
  });

  it("writes the same file either way", () => {
    const fileOf = (sample: SampleCopy) => {
      const { store, db } = open(sample);
      const projectIds = db.prepare("SELECT id FROM projects ORDER BY id").all();
      return uncounted(store.exportProjectData({ projectIds: projectIds.map(({ id }) => String(id)) }).tables.sessions);
    };
    expect(fileOf(imported(2))).toEqual(fileOf(imported()));
  });

  it("asks once about a start record made before the upgrade, then knows it", () => {
    const sample = imported(1);
    const old = new DatabaseSync(sample.databasePath);
    const row = old.prepare("SELECT id, project_id, idempotency_key AS key FROM sessions ORDER BY id LIMIT 1").get()!;
    old.prepare(`UPDATE sessions SET verification_json = '{"status":"in_progress"}' WHERE id = ?`).run(row.id!);
    const { root_path } = old.prepare("SELECT root_path FROM projects WHERE id = ?").get(row.project_id!)!;
    old.close();

    const { store } = open(sample);
    const call = (idempotencyKey: string) =>
      store.finalizeSession({
        projectRoot: String(root_path),
        idempotencyKey,
        title: "Finished",
        summary: "Finished.",
        verification: { status: "passed" },
      });
    expect(call(String(row.key))).toMatchObject({
      cause: "which_record",
      candidates: { total: 1, items: [{ idempotencyKey: `record:${row.id}`, inProgress: true, madeHere: false }] },
    });
    expect(call(`record:${row.id}`)).toMatchObject({ outcome: "finalized", session: { id: row.id } });
    expect(call(String(row.key))).toMatchObject({ outcome: "finalized", duplicate: true, session: { id: row.id } });
  });

  it("leaves a Session whose call this version stored under its own key", () => {
    const { store, db } = open(imported(1));
    const { id, root_path } = db.prepare("SELECT id, root_path FROM projects WHERE status = 'tracked'").get()!;
    const made = store.finalizeSession({
      projectRoot: String(root_path),
      idempotencyKey: "made-here",
      title: "Made here",
      summary: "Made here.",
    });
    if (made.outcome !== "finalized") throw new Error(made.outcome);
    undoSchemaMigration(db, 93);
    db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(db, { timeHashes: null });
    db.exec("COMMIT");
    expect(
      db
        .prepare("SELECT idempotency_key AS key, first_idempotency_key AS first FROM sessions WHERE id = ?")
        .get(made.session.id),
    ).toEqual({ key: "made-here", first: null });
    expect(made.session.projectId).toBe(id);
  });
});
