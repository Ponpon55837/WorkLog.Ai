import { copyFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { openDatabaseConnection } from "../../packages/storage/src/database-connection.js";
import { PROJECTIONS, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { ProjectDeletionService } from "../../packages/storage/src/project-deletion-service.js";
import { DERIVED_TABLES } from "../../packages/storage/src/projector/derived-tables.js";
import {
  isProjectionCurrent,
  runProjectionSlice,
  type ProjectionDefinition,
} from "../../packages/storage/src/projector/projector.js";
import { SearchRepository } from "../../packages/storage/src/search-repository.js";
import { buildProjections } from "../helpers/build-projections.js";
import { expectProjectionsMatchFacts } from "../helpers/projection-truth.js";
import { all, run } from "../helpers/projector-toy.js";
import { ftsState } from "../helpers/search-truth.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

/*
 * A project's derived rows leave by set (`forgetProject`). The rule run owner by owner is the measure: from the same
 * file, both leave every derived table and index the same.
 */

const BY_OWNER: readonly ProjectionDefinition[] = PROJECTIONS.map((projection) => ({
  ...projection,
  forgetProject: undefined,
}));
const SESSIONS = 6;

const connections: Array<{ close(): void }> = [];
const directories: string[] = [];
afterEach(() => {
  for (const connection of connections.splice(0)) connection.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

/** Two projects that name the same paths, one with a Session no projection can read, both with Knowledge and a page of its own. */
function fixture() {
  const directory = makeTemporaryDirectory("wi-project-bulk-");
  directories.push(directory);
  const path = join(directory, "facts.sqlite");
  const store = new WorkIntelligenceStore(path);
  const make = (name: string) => {
    const root = join(directory, name);
    mkdirSync(root);
    const { id } = store.addProject(name, root);
    store.updateProject(id, { status: "tracked" });
    const sessions = Array.from({ length: SESSIONS }, (_, index) => {
      const made = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `${name}-${index}`,
        title: `Synthetic ${name} ${index}`,
        summary: `alpha 查詢 ${name} ${index} `.repeat(1 + index * 40),
        changedFiles: ["src/shared.ts", `src/file-${index % 3}.ts`],
      });
      if (made.outcome !== "finalized") throw new Error(made.outcome);
      run(
        store.databaseHandle,
        `INSERT INTO knowledge (id, project_id, session_id, idempotency_key, kind, title, body, applies_to_json,
           created_at, updated_at)
         VALUES (?, ?, ?, ?, 'decision', 'alpha 搜尋', 'Synthetic rule.', '["src/**","src/shared.ts"]',
           '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
        `k-${made.session.id}`,
        id,
        made.session.id,
        `k${index}`,
      );
      return made.session.id;
    });
    return { id, name, sessions };
  };
  const [doomed, kept] = [make("Apiary"), make("Beehive")];
  const db = store.databaseHandle;
  for (const { id, name, sessions } of [doomed, kept]) {
    const sections = [{ heading: "Rules", content: "Synthetic.", sourceSessionIds: [sessions[0], doomed.sessions[2]] }];
    run(
      db,
      `INSERT INTO knowledge_pages (id, project_id, slug, title, question, version, sections_json, created_at, updated_at)
       VALUES (?, ?, 'rules', 'Rules', 'Which?', 1, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      `page-${name}`,
      id,
      JSON.stringify(sections),
    );
  }
  run(db, "UPDATE sessions SET changed_files_json = '[' WHERE id IN (?, ?)", doomed.sessions[1]!, kept.sessions[1]!);
  return { directory, path, store, db, doomed, kept };
}
type Fixture = ReturnType<typeof fixture>;

/** Every derived table by its rows, and the full-text indexes by every token they hold. */
function derived(db: DatabaseSync): Record<string, unknown> {
  const plain = DERIVED_TABLES.filter((table) => !table.endsWith("_fts"));
  return Object.fromEntries([
    ...plain.map((table) => [
      table,
      all(db, `SELECT * FROM ${table}`)
        .map((row) => JSON.stringify(row))
        .sort(),
    ]),
    ...["search_fts", "session_text_fts"].map((table) => [table, ftsState(db, table)]),
  ]) as Record<string, unknown>;
}

function deleteFrom(made: Fixture, name: string, projections: readonly ProjectionDefinition[]) {
  const path = join(made.directory, `${name}.sqlite`);
  copyFileSync(made.path, path);
  const db = openDatabaseConnection(path);
  connections.push(db);
  const backups = { directory: join(made.directory, `${name}-backups`) };
  const service = new ProjectDeletionService(db, path, backups, new SearchRepository(db), projections);
  return { db, counts: service.deleteProject(made.doomed.id, made.doomed.name).deletedCounts };
}

const sliceEach = (db: DatabaseSync, work: "changes" | "walk", maxEntities: number) =>
  PROJECTIONS.forEach((projection) => runProjectionSlice(db, projection, work, { maxEntities }));

const STATES: ReadonlyArray<readonly [string, (made: Fixture) => void]> = [
  ["current", ({ store }) => buildProjections(store)],
  ["never built", () => {}],
  [
    "behind",
    ({ store, db, doomed, kept }) => {
      buildProjections(store);
      for (const { sessions } of [doomed, kept]) {
        run(db, "UPDATE sessions SET title = 'alpha later' WHERE id = ?", sessions[0]!);
        run(db, `UPDATE sessions SET changed_files_json = '["src/new.ts"]' WHERE id = ?`, sessions[3]!);
      }
      sliceEach(db, "changes", 1);
    },
  ],
  [
    "part-way in a walk",
    ({ db }) => {
      sliceEach(db, "walk", 1);
      sliceEach(db, "walk", 3);
    },
  ],
  [
    "current but for a Session deleted before",
    ({ store, db, doomed, kept }) => {
      buildProjections(store);
      for (const { sessions } of [doomed, kept]) run(db, "DELETE FROM sessions WHERE id = ?", sessions[4]!);
    },
  ],
];

describe("a project deleted by set", () => {
  it.each(STATES)("leaves what the rule leaves owner by owner, the projections %s", (_, reach) => {
    const made = fixture();
    reach(made);
    made.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    made.store.close();
    const bulk = deleteFrom(made, "bulk", PROJECTIONS);
    const owner = deleteFrom(made, "owner", BY_OWNER);
    expect(bulk.counts).toEqual(owner.counts);
    expect(derived(bulk.db)).toEqual(derived(owner.db));
    while (!PROJECTIONS.every((projection) => isProjectionCurrent(bulk.db, projection))) {
      sliceEach(bulk.db, "changes", 500);
      sliceEach(bulk.db, "walk", 500);
    }
    expectProjectionsMatchFacts(bulk.db);
  });

  it("runs the rule only for a skipped Session and another project's page that cites one, whatever the project holds", () => {
    const made = fixture();
    buildProjections(made.store);
    made.db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    made.store.close();
    const derivedOwners: string[] = [];
    const counted = PROJECTIONS.map((projection) => ({
      ...projection,
      derive: ((db, owner) => {
        derivedOwners.push(owner.id);
        return projection.derive(db, owner);
      }) as ProjectionDefinition["derive"],
    }));
    deleteFrom(made, "counted", counted);
    expect([...new Set(derivedOwners)].sort()).toEqual([made.doomed.sessions[1]!, "page-Beehive"].sort());
  });
});
