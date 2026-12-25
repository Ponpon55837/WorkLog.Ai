import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { gunzipSync } from "node:zlib";
import { afterEach, describe, expect, it } from "vitest";
import { applySchemaMigrations, SCHEMA_MIGRATION_VERSIONS } from "../../packages/storage/src/schema-migrations.js";
import { ATTENTION_CHOICES, STORED_TIME_HASHES } from "../../packages/storage/src/stored-time-hashes.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

/*
 * `fixtures/reminders/release-1.7.36.sqlite.gz` holds reminders the 1.7.36 build itself hid (`generate.mjs` there), so
 * what the upgrade expects of them is not computed by the code under test.
 */
const FIXTURE = new URL("../fixtures/reminders/release-1.7.36.sqlite.gz", import.meta.url);
/** The kinds hidden in each project of the fixture that is tracked; `came-back` shows its hidden one again. */
const HIDDEN: Record<string, string[]> = {
  late: ["knowledge_page"],
  tied: ["knowledge_page"],
  "checked-behind": ["knowledge_page"],
  "voided-source": ["knowledge_page"],
  // Not the report request: migration 56 fails every one still open, so its reminder says something new.
  "every-kind": ["backfill", "decision", "knowledge", "metadata", "outstanding"],
  "came-back": [],
};

const directories: string[] = [];
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function released(): { path: string; backups: string } {
  const directory = mkdtempSync(join(tmpdir(), "wi-release-reminders-"));
  directories.push(directory);
  const path = join(directory, "work.db");
  writeFileSync(path, gunzipSync(readFileSync(FIXTURE)));
  return { path, backups: join(directory, "backups") };
}

function open({ path, backups }: { path: string; backups: string }): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path, { backup: { directory: backups } });
  stores.push(store);
  return store;
}

const database = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;

function hiddenByProject(store: WorkIntelligenceStore): Record<string, string[]> {
  const found: Record<string, string[]> = {};
  for (const project of store.listProjects()) {
    if (project.status !== "tracked") continue;
    const result = store.getAttention({ projectId: project.id, view: "suppressed", pageSize: 50 });
    if (result.outcome !== "attention") throw new Error(result.outcome);
    found[project.name] = result.items.map((item) => item.kind).sort();
  }
  return found;
}

/** How many of the paused project's choices took the present form, of how many. */
const pausedChoices = (db: DatabaseSync) =>
  db
    .prepare(
      `SELECT substr(a.source_revision, 1, 2) AS form FROM attention_preferences a
       JOIN projects p ON p.id = a.project_id WHERE p.name = 'paused' AND a.kind <> 'synthesis'`,
    )
    .all()
    .map((row) => (row as { form: string }).form);

/** The migrations up to `last` as the product runs them, committed, the later ones held back. */
function migrateThrough(path: string, last: number): void {
  const db = new DatabaseSync(path);
  db.exec("BEGIN IMMEDIATE");
  const later = SCHEMA_MIGRATION_VERSIONS.filter((version) => version > last);
  const hold = db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, 'held back', '')");
  for (const version of later) hold.run(version);
  applySchemaMigrations(db, { timeHashes: STORED_TIME_HASHES, attentionChoices: ATTENTION_CHOICES });
  db.prepare("DELETE FROM schema_migrations WHERE name = 'held back'").run();
  db.exec("COMMIT");
  db.close();
}

describe("reminders hidden by 1.7.36", () => {
  it("stay hidden after the upgrade, and only those", () => {
    const store = open(released());
    expect(hiddenByProject(store)).toEqual(HIDDEN);
    expect(pausedChoices(database(store))).toEqual(["2:", "2:", "2:", "2:", "2:"]);
  });

  it.each([57, 72, 77])("stay hidden when the upgrade stopped after migration %i and ran again", (last) => {
    const fixture = released();
    migrateThrough(fixture.path, last);
    const store = open(fixture);
    expect(hiddenByProject(store)).toEqual(HIDDEN);
    expect(pausedChoices(database(store))).toEqual(["2:", "2:", "2:", "2:", "2:"]);
  });

  it("are left as they were when the upgrade fails in its last step, and stay hidden when it runs again", () => {
    const fixture = released();
    const db = new DatabaseSync(fixture.path);
    const before = db.prepare("SELECT source_revision FROM attention_preferences ORDER BY id").all();
    const failing = {
      ...ATTENTION_CHOICES,
      carry: () => {
        throw new Error("Fictional failure.");
      },
    };
    db.exec("BEGIN IMMEDIATE");
    expect(() => applySchemaMigrations(db, { timeHashes: STORED_TIME_HASHES, attentionChoices: failing })).toThrow(
      "Fictional failure.",
    );
    db.exec("ROLLBACK");
    expect(db.prepare("SELECT source_revision FROM attention_preferences ORDER BY id").all()).toEqual(before);
    db.close();
    expect(hiddenByProject(open(fixture))).toEqual(HIDDEN);
  });

  it("move no revision, stamp or queue by being carried", () => {
    const counters = (hide: boolean) => {
      const fixture = released();
      // The same rows are written either way, so only what the upgrade does with a hidden one differs.
      const raw = new DatabaseSync(fixture.path);
      raw.exec(`UPDATE attention_preferences SET state = ${hide ? "state" : "'visible'"}`);
      raw.close();
      const db = database(open(fixture));
      const one = (sql: string) => db.prepare(sql).all();
      return {
        revision: one("SELECT data_revision FROM change_revisions"),
        sessions: one("SELECT id, change_seq, content_seq, receipt_revision FROM sessions ORDER BY id"),
        knowledge: one("SELECT id, change_seq FROM knowledge ORDER BY id"),
        changes: one("SELECT * FROM record_changes ORDER BY 1, 2, 3"),
        related: one("SELECT COUNT(*) AS count FROM related_work_dirty"),
        search: one("SELECT * FROM projection_state"),
      };
    };
    expect(counters(true)).toEqual(counters(false));
  });
});
