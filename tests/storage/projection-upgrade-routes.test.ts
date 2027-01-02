import { copyFileSync, rmSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import { PROJECTIONS, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { rebuildProjectionOn } from "../../packages/storage/src/projector/maintenance.js";
import { registerSearchFold } from "../../packages/storage/src/search-fold.js";
import { buildProjections } from "../helpers/build-projections.js";
import { applyMigrationsThrough } from "../helpers/schema-migration-fixture.js";
import { settle } from "../helpers/session-paths-world.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

// Migration 81 rewrites rows that exist (content times, page marks, reports, conventions). A released database meets it
// before any projection was built; a development database stopped at schema 80 has them built already. Both must hold
// the same facts afterwards, and projections that only catch up must hold what a rebuild gives. A projection that a later
// migration gave another table cannot be built at schema 80 by this build: it stands there as an earlier version left it.

const PROJECTED_SCHEMA = 80;
/** The last schema before the changes after a rule and the state of the Knowledge pages were stored (84, 85). */
const BEFORE_STORED_ANSWERS = 83;
const directory = makeTemporaryDirectory("wi-projection-routes-");
afterAll(() => rmSync(directory, { recursive: true, force: true }));

type Tables = Record<string, unknown[]>;

function released(name: string): string {
  const path = join(directory, `${name}.sqlite`);
  copyFileSync(join(import.meta.dirname, "../fixtures/upgrade/schema-46.sqlite"), path);
  return path;
}

/** The path projection as those schemas have it: an earlier version, with a row that its next build must not keep. */
const EARLIER_PATHS = `INSERT INTO projection_state (name, version, last_revision)
  VALUES ('session_paths', 3, (SELECT data_revision FROM change_revisions));
  INSERT INTO path_stats VALUES ('gone', 'src/gone.ts', 1, 0, 0, 0)`;

/** The released database `name` taken to `schema` with its projections built there, after `change` to its rows. */
function projected(name: string, schema: number, change: (db: DatabaseSync) => void = () => {}): string {
  const path = released(name);
  const db = new DatabaseSync(path);
  registerSearchFold(db);
  applyMigrationsThrough(db, schema);
  change(db);
  const exists = db.prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = ?");
  const runs = PROJECTIONS.filter(({ tables }) => tables.every((table) => exists.get(table)));
  expect(runs.map(({ name }) => name)).toEqual(["search", "session_text"]);
  for (const projection of runs) settle(db, projection);
  db.exec(EARLIER_PATHS);
  db.close();
  return path;
}

function upgraded<T>(path: string, read: (store: WorkIntelligenceStore, db: DatabaseSync) => T): T {
  const store = new WorkIntelligenceStore(path, { backup: { directory: `${path}-backups` } });
  try {
    return read(store, store.databaseHandle);
  } finally {
    store.close();
  }
}

/** The rows of `tables`, each table's in an order of their own content. */
function rowsOf(db: DatabaseSync, tables: readonly string[]): Tables {
  return Object.fromEntries(
    tables.map((table) => [
      table,
      db
        .prepare(`SELECT * FROM "${table}"`)
        .all()
        .map((row) => JSON.stringify(row, (_, value: unknown) => (value instanceof Uint8Array ? [...value] : value)))
        .sort(),
    ]),
  );
}

const projectionTables = PROJECTIONS.flatMap(({ tables, aggregates }) => [...tables, ...aggregates]);
/** The view of the full-text index's terms, which holds no row of its own. */
const TERMS_VIEW = "session_text_terms";

/** Every table that holds facts: not the projections', nor the queue and the state that say how far they are. */
function facts(db: DatabaseSync): Tables {
  const names = db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name")
    .all()
    .map((row) => String(row.name));
  const derived = (name: string) =>
    projectionTables.some((table) => name === table || name.startsWith(`${table}_`)) ||
    name.startsWith("projection_") ||
    name === TERMS_VIEW;
  const rows = rowsOf(
    db,
    names.filter((name) => !derived(name) && name !== "record_changes" && name !== "schema_migrations"),
  );
  // Each upgraded file is a computer of its own and counts its changes under its own code.
  const { author } = db.prepare("SELECT author FROM change_revisions").get() as { author: string };
  return JSON.parse(JSON.stringify(rows).replaceAll(author, "<author>")) as Tables;
}

/** What the projections hold once they caught up, and what they hold rebuilt from the facts. */
function caughtUpAndRebuilt(store: WorkIntelligenceStore, db: DatabaseSync): [Tables, Tables] {
  buildProjections(store);
  const caughtUp = rowsOf(db, projectionTables);
  for (const projection of PROJECTIONS) expect(rebuildProjectionOn(db, projection)).toBe(true);
  return [caughtUp, rowsOf(db, projectionTables)];
}

describe("the upgrade past schema 80", () => {
  it.each([PROJECTED_SCHEMA, BEFORE_STORED_ANSWERS])(
    "gives a released database and one with projections built at schema %i the same facts and projections",
    (schema) => {
      const [direct, stopped] = [released(`direct-${schema}`), projected(`stopped-${schema}`, schema)].map((path) =>
        upgraded(path, (store, db) => ({ facts: facts(db), projections: caughtUpAndRebuilt(store, db) })),
      );
      expect(stopped!.facts).toEqual(direct!.facts);
      expect(stopped!.projections[0]).toEqual(stopped!.projections[1]);
      expect(stopped!.projections[0]).toEqual(direct!.projections[0]);
      for (const table of PROJECTIONS.flatMap(({ tables }) => tables))
        if (table !== "knowledge_applies") expect(stopped!.projections[0][table], table).not.toEqual([]);
    },
  );

  it("queues the conventions it withdraws, so the projections built before it catch up", () => {
    const path = projected("convention", PROJECTED_SCHEMA, (db) => {
      const ids = db.prepare("SELECT id FROM knowledge WHERE status = 'active' ORDER BY id").all();
      expect(ids.length).toBeGreaterThan(1);
      db.exec(`UPDATE knowledge SET convention_confirmed_at = '2027-01-01T00:00:00.000Z',
        applies_to_json = '["src/valve.ts"]' WHERE status = 'active'`);
      db.prepare(
        `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at)
         SELECT 'contradiction', k.id, k.project_id, s.id, 'contradicted', '2027-01-02T00:00:00.000Z'
         FROM knowledge k JOIN sessions s ON s.project_id = k.project_id
         WHERE k.id = ? ORDER BY s.completed_at DESC LIMIT 1`,
      ).run(String(ids[0]!.id));
    });
    const held = () => {
      const db = new DatabaseSync(path, { readOnly: true });
      try {
        const count = (where: string) =>
          db.prepare(`SELECT COUNT(*) AS n FROM knowledge WHERE ${where}`).get() as { n: number };
        return {
          revision: db.prepare("SELECT data_revision AS n FROM change_revisions").get(),
          conventions: count("convention_confirmed_at IS NOT NULL").n,
        };
      } finally {
        db.close();
      }
    };
    const before = held();
    const { queued, projections } = upgraded(path, (store, db) => ({
      queued: db
        .prepare("SELECT entity_type, entity_id FROM record_changes WHERE revision > ?")
        .all(Number(before.revision!.n)),
      projections: caughtUpAndRebuilt(store, db),
    }));
    expect(held().conventions).toBe(before.conventions - 1);
    expect(queued).toHaveLength(1);
    expect(queued[0]).toMatchObject({ entity_type: "knowledge" });
    expect(projections[0]).toEqual(projections[1]);
    expect(projections[0].knowledge_applies).not.toEqual([]);
  });
});
