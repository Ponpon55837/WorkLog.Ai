import { createHash } from "node:crypto";
import { buildProjections } from "../helpers/build-projections.js";
import { copyFileSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import { VERSIONED_TABLES } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/schema-migrations.js";
import { pagesHeld, pagesTruth } from "../helpers/knowledge-page-truth.js";
import { listViolations } from "../helpers/list-invariant.js";
import { copySample } from "../helpers/sample-copy.js";
import { applyMigrationsThrough } from "../helpers/schema-migration-fixture.js";
import { expectStampInvariant, stampedTables } from "../helpers/stamp-invariant.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type TableFingerprint = { columns: string[]; rows: number; hash: string };
type Fingerprint = Record<string, TableFingerprint>;
type FixtureEntry = {
  file: string;
  schemaVersion: number;
  sourceVersion: string;
  sha256: string;
  containsPrivateBlockRedactions: boolean;
  fingerprint: Fingerprint;
};

const fixtureDirectory = resolve(import.meta.dirname, "../fixtures/upgrade");
// Loaded by URL because the helper is plain ESM shared with scripts/generate-upgrade-fixtures.mjs.
const { fingerprintDatabase } = (await import(pathToFileURL(join(fixtureDirectory, "fingerprint.mjs")).href)) as {
  fingerprintDatabase: (
    path: string,
    options?: { columnsByTable?: Map<string, string[]>; excludedTables?: string[] },
  ) => Fingerprint;
};
const manifest = JSON.parse(readFileSync(join(fixtureDirectory, "manifest.json"), "utf8")) as {
  fixtures: FixtureEntry[];
};
const fixtures = [...manifest.fixtures].sort((a, b) => a.schemaVersion - b.schemaVersion);
const newestFixture = fixtures.at(-1)!;
const upgradable = fixtures.filter((fixture) => fixture.schemaVersion < LATEST_SCHEMA_VERSION);

const FIRST_BRANCH_MIGRATION = 47;

const BACKFILLED_COLUMNS = [
  // Migration 96: this database's own code, and each row as changed once under it.
  "change_revisions.author",
  ...VERSIONED_TABLES.map((table) => `${table}.vv`),
  "knowledge_pages.walk_seq",
  "sessions.content_updated_at",
  "evidence.state_changed_at",
  "session_diagrams.state_changed_at",
  "knowledge_audit.sequence",
  // Every existing row of a stamped table is numbered (migrations 54, 55, 59 and 77).
  ...[
    "session_links",
    "sessions",
    "knowledge",
    "knowledge_candidates",
    "agent_review_request_items",
    "knowledge_audit",
    "knowledge_feedback",
    "knowledge_page_versions",
    "outstanding_items",
    "evidence",
    "projects",
  ].map((table) => `${table}.walk_seq`),
];
/** Filled by migration 72 from the page's save time; compared apart. */
const REWRITTEN_COLUMNS = [
  "knowledge_pages.covered_through_completed_at",
  // Migration 81 lands every page's sections (`knowledge-page-source-marks.ts`).
  "knowledge_pages.source_marks_json",
  // Migration 81 clears a content time before `updated_at`; only samples from schema 42 on hold the column.
  "sessions.content_updated_at",
];
/**
 * Columns a later migration dropped (56: `is_current`, read into replacement records; 94: `update_requested_at`, read
 * into request rows and compared apart).
 */
const DROPPED_COLUMNS = ["report_summaries.is_current", "knowledge_pages.update_requested_at"];
/** Tables a later migration dropped (79: what related work kept; it reads the paths projection). */
const DROPPED_TABLES = ["related_work_dirty", "related_work_paths"];
const TOKEN = "zebrafixturetoken";
const SEEDED_SESSIONS = 6;
const PRIVATE_TEXT = "zephyrquill";
const tempDirs: string[] = [];

function sha256File(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function tempDirectory(): string {
  const directory = makeTemporaryDirectory("work-intelligence-upgrade-sample-");
  tempDirs.push(directory);
  return directory;
}

/** Copies a committed fixture into a fresh temp dir (opening it in place would create -wal/-shm next to it). */
function copyFixture(fixture: FixtureEntry) {
  const root = tempDirectory();
  const databasePath = join(root, "wi.sqlite");
  copyFileSync(join(fixtureDirectory, fixture.file), databasePath);
  return { root, databasePath, backupDirectory: join(root, "backups") };
}

function openStore(location: { databasePath: string; backupDirectory: string }): WorkIntelligenceStore {
  return new WorkIntelligenceStore(location.databasePath, { backup: { directory: location.backupDirectory } });
}

function backupFiles(directory: string): string[] {
  try {
    return readdirSync(directory)
      .filter((name) => name.endsWith(".sqlite"))
      .sort();
  } catch {
    return [];
  }
}

function withDatabase<T>(path: string, read: (db: DatabaseSync) => T): T {
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    return read(db);
  } finally {
    db.close();
  }
}

/**
 * The counter is the one value an upgrade may move: a walk_seq backfill (migration 54) numbers rows above it and moves it
 * to the largest value given, so the next allocation is above every value in use. Everything else in it is unchanged,
 * and migration 88's column starts with nothing owed.
 */
function expectCounterAboveStamps(beforePath: string, afterPath: string): void {
  const counter = (path: string) =>
    withDatabase(path, (db) => db.prepare("SELECT * FROM change_revisions").get() as Record<string, number | string>);
  const before = counter(beforePath);
  const stamps = withDatabase(afterPath, (db) => {
    expectStampInvariant(db, "after an upgrade");
    return stampedTables(db).map(
      (name) => (db.prepare(`SELECT COALESCE(MAX(walk_seq), 0) AS top FROM "${name}"`).get() as { top: number }).top,
    );
  });
  expect(counter(afterPath)).toEqual({
    ...before,
    data_revision: Math.max(Number(before.data_revision), ...stamps),
    rewrite_owed_revision: null,
    author: expect.stringMatching(/^[\w-]{11}$/),
  });
}

/**
 * The fingerprint of the sample before and after its upgrade over the columns that still exist. The before side is the
 * pre-migration backup, which equals the sample (checked above).
 */
function survivingFingerprints(fixture: FixtureEntry, backupPath: string, databasePath: string) {
  // The search tables are derived: migration 77 makes them again, empty, and the search projection builds them.
  const columns = new Map(
    Object.entries(fixture.fingerprint)
      .filter(([table]) => !table.startsWith("search_"))
      .map(([table, value]) => [
        table,
        value.columns.filter((column) => ![...DROPPED_COLUMNS, ...REWRITTEN_COLUMNS].includes(`${table}.${column}`)),
      ]),
  );
  return {
    before: fingerprintDatabase(backupPath, { columnsByTable: columns }),
    after: fingerprintDatabase(databasePath, { columnsByTable: columns }),
  };
}

function migrationRows(path: string): unknown[] {
  return withDatabase(path, (db) =>
    db.prepare("SELECT version, name, applied_at FROM schema_migrations ORDER BY version").all(),
  );
}

function schemaVersion(path: string): number {
  return withDatabase(
    path,
    (db) => (db.prepare("SELECT MAX(version) AS version FROM schema_migrations").get() as { version: number }).version,
  );
}

function pragmaRows(path: string, pragma: string): unknown[] {
  return withDatabase(path, (db) => db.prepare(`PRAGMA ${pragma}`).all());
}

afterEach(() => {
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("upgrade sample integrity", () => {
  it.each(fixtures.map((fixture) => [fixture.file, fixture] as const))(
    "%s matches its manifest sha256 and fingerprint",
    (_name, fixture) => {
      expect(
        sha256File(join(fixtureDirectory, fixture.file)),
        `${fixture.file} bytes changed; regenerated by accident?`,
      ).toBe(fixture.sha256);
      const location = copyFixture(fixture);
      expect(fingerprintDatabase(location.databasePath)).toEqual(fixture.fingerprint);
    },
  );
});

describe("upgrade sample coverage guard", () => {
  it("has an upgrade sample for the schema before the latest", () => {
    // N-1 guard: shipping migration N+1 requires a real schema-N sample (the N -> N+1 upgrade path), so the newest
    // committed sample must be at least LATEST - 1. (Schema LATEST itself cannot be sampled before a release ships it.)
    // Contiguity of older samples is deliberately NOT required: a schema that was never released alone, or whose
    // release can no longer be built, may be skipped without blocking releases.
    // Branch migrations (1.8.0, from 47) are squashed into one schema version at the final merge, so their sample is
    // the schema before the first of them; a provisional branch schema is never sampled.
    const previous = Math.min(LATEST_SCHEMA_VERSION - 1, FIRST_BRANCH_MIGRATION - 1);
    expect(
      fixtures.map((fixture) => fixture.schemaVersion),
      `No upgrade sample for schema ${previous} (newest fixture is schema ${newestFixture.schemaVersion}, latest is ${LATEST_SCHEMA_VERSION}). ` +
        `Add the release that introduced schema ${previous} to SOURCES in scripts/generate-upgrade-fixtures.mjs ` +
        `(schemaVersion, sourceVersion, commit, privateBlocks) and run: node scripts/generate-upgrade-fixtures.mjs ` +
        `then commit tests/fixtures/upgrade/schema-${previous}.sqlite and manifest.json.`,
    ).toContain(previous);
    expect(newestFixture.schemaVersion).toBeLessThanOrEqual(LATEST_SCHEMA_VERSION);
  });
});

describe("migration 68 on a real sample", () => {
  // The newest real sample is upgraded to schema 67, read, then upgraded by 68 and every later migration and read again:
  // every Session keeps each value it had, change_seq and walk_seq included, and the counter moves only by the projects
  // migration 77 numbers.
  // The table-hash check below compares the sample with its backup; it cannot see a value 68 itself changed after
  // 47 to 67 had already numbered the rows.
  it("keeps the commit, the branch and both stamps of every Session, value by value", () => {
    const fixture = upgradable.at(-1)!;
    const location = copyFixture(fixture);
    const older = new DatabaseSync(location.databasePath);
    applyMigrationsThrough(older, 67);
    older.close();
    const read = () =>
      withDatabase(location.databasePath, (db) => ({
        sessions: db
          .prepare("SELECT id, commit_sha, git_branch, walk_seq, change_seq FROM sessions ORDER BY id")
          .all() as Array<Record<string, unknown>>,
        counter: db.prepare("SELECT * FROM change_revisions").get()!,
        projects: Number(db.prepare("SELECT COUNT(*) AS n FROM projects").get()!.n),
        hasCheckout: (db.prepare("PRAGMA table_info(sessions)").all() as Array<{ name: string }>).some(
          (column) => column.name === "checkout",
        ),
      }));
    const before = read();
    expect(before.hasCheckout).toBe(false);
    expect(before.sessions).toHaveLength(SEEDED_SESSIONS);
    // Every Session of the sample has a commit, a number in walk_seq and a change_seq that no write has moved yet (0).
    expect(
      before.sessions.every(
        (row) => typeof row.commit_sha === "string" && Number(row.walk_seq) > 0 && row.change_seq === 0,
      ),
    ).toBe(true);
    openStore(location).close();
    const after = read();
    expect(after.hasCheckout).toBe(true);
    expect(after.sessions).toEqual(before.sessions);
    // Migration 77 stamps the projects and migration 85 the one page; 68 moves nothing.
    expect(before.projects).toBeGreaterThan(0);
    expect(after.counter).toEqual({
      ...before.counter,
      data_revision: Number(before.counter.data_revision) + before.projects + 1,
      rewrite_owed_revision: null,
      author: expect.stringMatching(/^[\w-]{11}$/),
    });
  });
});

describe("upgrading committed samples", () => {
  it.each(upgradable.map((fixture) => [fixture.file, fixture] as const))(
    "%s upgrades to the latest schema without losing data",
    (_name, fixture) => {
      const location = copyFixture(fixture);
      const store = openStore(location);
      let hits: unknown;
      try {
        buildProjections(store);
        hits = store.search(TOKEN);
        expect(store.getDashboardSummary()).toMatchObject({ finalizedSessions: SEEDED_SESSIONS });
      } finally {
        store.close();
      }

      const backups = backupFiles(location.backupDirectory);
      expect(backups).toHaveLength(1);
      expect(backups[0]).toMatch(new RegExp(`-pre-migration-v${fixture.schemaVersion + 1}-.*\\.sqlite$`));
      expect(fingerprintDatabase(join(location.backupDirectory, backups[0]!))).toEqual(fixture.fingerprint);

      expect(schemaVersion(location.databasePath)).toBe(LATEST_SCHEMA_VERSION);
      expect(pragmaRows(location.databasePath, "integrity_check")).toEqual([{ integrity_check: "ok" }]);
      // Every list has exactly its listed rows, and the items table's time triggers are those of a new database.
      const fresh = new WorkIntelligenceStore(":memory:");
      const itemTriggers = (db: DatabaseSync) =>
        db
          .prepare("SELECT sql FROM sqlite_master WHERE name LIKE 'trg_instant_outstanding_items_%' ORDER BY name")
          .all();
      withDatabase(location.databasePath, (db) => {
        expect(listViolations(db)).toEqual([]);
        const tables = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table'")
          .all()
          .map(({ name }) => name);
        expect(tables.filter((name) => DROPPED_TABLES.includes(String(name)))).toEqual([]);
        expect(itemTriggers(db)).toEqual(itemTriggers(fresh.databaseHandle));
      });
      fresh.close();
      expect(pragmaRows(location.databasePath, "foreign_key_check")).toEqual([]);
      // FTS5 integrity-check raises on a corrupt index; it is an INSERT command, so it needs a writable handle.
      const fts = new DatabaseSync(location.databasePath);
      try {
        expect(() => fts.exec("INSERT INTO search_fts(search_fts) VALUES ('integrity-check')")).not.toThrow();
      } finally {
        fts.close();
      }

      const { before: kept, after } = survivingFingerprints(
        fixture,
        join(location.backupDirectory, backups[0]!),
        location.databasePath,
      );
      expectCounterAboveStamps(join(location.backupDirectory, backups[0]!), location.databasePath);
      for (const [table, before] of Object.entries(kept)) {
        if (table === "change_revisions" || table.startsWith("search_") || DROPPED_TABLES.includes(table)) continue;
        expect({ table, rows: after[table]?.rows, hash: after[table]?.hash }, `table ${table} changed`).toEqual({
          table,
          rows: before.rows,
          hash: before.hash,
        });
      }

      // Columns added by later migrations: a column added without a DEFAULT (migrations 32 and 33 add only such columns)
      // is NULL on rows that predate it; a column added with a DEFAULT must hold exactly that default on old rows.
      withDatabase(location.databasePath, (db) => {
        for (const [table, before] of Object.entries(fixture.fingerprint)) {
          // The search tables are made anew and built from the records, as above.
          if (table.startsWith("search_")) continue;
          const addedColumns = (
            db.prepare(`PRAGMA table_info("${table}")`).all() as Array<{ name: string; dflt_value: string | null }>
          ).filter((column) => !before.columns.includes(column.name));
          for (const column of addedColumns.filter(
            (entry) => entry.dflt_value !== null && !BACKFILLED_COLUMNS.includes(`${table}.${entry.name}`),
          )) {
            const count = db
              .prepare(`SELECT COUNT(*) AS count FROM "${table}" WHERE "${column.name}" IS NOT ${column.dflt_value}`)
              .get() as { count: number };
            expect({ table, column: column.name, differsFromDefault: count.count }).toEqual({
              table,
              column: column.name,
              differsFromDefault: 0,
            });
          }
          const added = addedColumns
            .filter(
              (entry) =>
                entry.dflt_value === null &&
                ![...BACKFILLED_COLUMNS, ...REWRITTEN_COLUMNS].includes(`${table}.${entry.name}`),
            )
            .map((entry) => entry.name);
          for (const column of added) {
            const count = db
              .prepare(`SELECT COUNT(*) AS count FROM "${table}" WHERE "${column}" IS NOT NULL`)
              .get() as {
              count: number;
            };
            expect({ table, column, nonNull: count.count }).toEqual({ table, column, nonNull: 0 });
          }
        }
      });

      if (fixture.fingerprint.sessions?.columns.includes("content_updated_at")) {
        const contentTimes = (path: string, value: string) =>
          withDatabase(path, (db) => db.prepare(`SELECT id, ${value} AS content FROM sessions ORDER BY id`).all());
        expect(contentTimes(location.databasePath, "content_updated_at")).toEqual(
          // Migration 81: no release before it can vouch for one.
          contentTimes(join(location.backupDirectory, backups[0]!), "NULL"),
        );
      }

      // Migration 72 (#659): every written page holds a position, the save time where the release stored none.
      withDatabase(location.databasePath, (db) => {
        const positions = db
          .prepare(
            "SELECT covered_through_completed_at AS position, sourced_through FROM knowledge_pages WHERE version > 0",
          )
          .all() as Array<{ position: string; sourced_through: string }>;
        expect(positions.length).toBeGreaterThan(0);
        for (const page of positions) expect([page.sourced_through, ""]).toContain(page.position);
      });

      // Migration 94 (#609): each stored request time is one waiting row, and there is no other.
      expect(
        withDatabase(location.databasePath, (db) =>
          db.prepare("SELECT * FROM knowledge_page_update_requests ORDER BY id").all(),
        ),
      ).toEqual(
        withDatabase(join(location.backupDirectory, backups[0]!), (db) =>
          db
            .prepare(
              `SELECT 'page:' || id || ':' || update_requested_at AS id, id AS page_id, project_id,
                      update_requested_at AS requested_at, NULL AS answered_by
               FROM knowledge_pages WHERE update_requested_at IS NOT NULL ORDER BY 1`,
            )
            .all(),
        ),
      );

      // Migration 68 (#706), on the data of a release that never had it: no Session has a source, no project follows
      // worktrees, and every older commit is still the claim it was. Migration 70: no project was granted a checkout, and
      // its two triggers took the place of the one 68 made.
      withDatabase(location.databasePath, (db) => {
        const count = (sql: string) => (db.prepare(sql).get() as { count: number }).count;
        expect(count("SELECT COUNT(*) AS count FROM sessions WHERE checkout IS NOT NULL")).toBe(0);
        expect(count("SELECT COUNT(*) AS count FROM sessions")).toBeGreaterThan(0);
        expect(count("SELECT COUNT(*) AS count FROM projects WHERE follow_worktrees <> 0")).toBe(0);
        expect(count("SELECT COUNT(*) AS count FROM projects WHERE git_checkout_root IS NOT NULL")).toBe(0);
        expect(count("SELECT COUNT(*) AS count FROM projects")).toBeGreaterThan(0);
        expect(
          db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'projects' ORDER BY name")
            .all()
            .map(({ name }) => name)
            .filter((name) => /follow|grant/.test(String(name))),
        ).toEqual(["trg_projects_grant_checkout", "trg_projects_grant_root"]);
      });

      // Migration 69 (#706 A3 r3, r4), on the data of a release that never had it: no event is the server's (the rows
      // were written before anything told who wrote them), every one is `unverified` (a record, not a fact) through the
      // column default, and the column is there for the next write.
      withDatabase(location.databasePath, (db) => {
        const count = (sql: string) => (db.prepare(sql).get() as { count: number }).count;
        expect(count("SELECT COUNT(*) AS count FROM work_events")).toBeGreaterThan(0);
        expect(count("SELECT COUNT(*) AS count FROM work_events WHERE origin IS NOT 'unverified'")).toBe(0);
      });

      const found = hits as Array<{ session: { id: string } }>;
      expect(new Set(found.map((hit) => hit.session.id)).size).toBe(SEEDED_SESSIONS);
      if (fixture.containsPrivateBlockRedactions) {
        withDatabase(location.databasePath, (db) => {
          const tables = db
            .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'")
            .all() as Array<{ name: string }>;
          for (const { name } of tables) {
            const columns = (db.prepare(`PRAGMA table_info("${name}")`).all() as Array<{ name: string }>).map(
              (column) => column.name,
            );
            if (columns.length === 0) continue;
            const clause = columns.map((column) => `CAST("${column}" AS TEXT) LIKE ?`).join(" OR ");
            const found = db
              .prepare(`SELECT COUNT(*) AS count FROM "${name}" WHERE ${clause}`)
              .get(...columns.map(() => `%${PRIVATE_TEXT}%`)) as { count: number };
            expect({ table: name, found: found.count }).toEqual({ table: name, found: 0 });
          }
        });
      }

      const migrations = migrationRows(location.databasePath);
      expect(migrations.at(-1)).toMatchObject({ version: LATEST_SCHEMA_VERSION });
      openStore(location).close();
      expect(backupFiles(location.backupDirectory)).toEqual(backups);
      expect(migrationRows(location.databasePath)).toEqual(migrations);
    },
  );

  it("adds the bounded-query indexes (migration 47, keyed by walk_seq since 55) to the schema-46 sample without changing a row", () => {
    const fixture = fixtures.find((candidate) => candidate.schemaVersion === 46);
    expect(fixture, "schema-46.sqlite (1.7.20) is the source of the 46 -> 47 upgrade").toBeDefined();
    const location = copyFixture(fixture!);
    openStore(location).close();
    const indexes = withDatabase(location.databasePath, (db) =>
      (
        db.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND tbl_name = 'sessions'").all() as Array<{
          name: string;
        }>
      ).map((row) => row.name),
    );
    // Audit rows are numbered once per Knowledge, in the order they were written.
    const numbering = withDatabase(location.databasePath, (db) => {
      const rows = db
        .prepare("SELECT knowledge_id, sequence FROM knowledge_audit ORDER BY knowledge_id, occurred_at, rowid")
        .all() as Array<{ knowledge_id: string; sequence: number }>;
      const next = new Map<string, number>();
      return rows.filter((row) => {
        const expected = (next.get(row.knowledge_id) ?? 0) + 1;
        next.set(row.knowledge_id, expected);
        return row.sequence !== expected;
      }).length;
    });
    expect(numbering).toBe(0);
    expect(indexes).toEqual(
      expect.arrayContaining([
        "idx_sessions_project_completed_walk",
        "idx_sessions_project_walk",
        "idx_sessions_project_voided_completed",
        "ux_sessions_walk_seq",
      ]),
    );
    const backupPath = join(location.backupDirectory, backupFiles(location.backupDirectory)[0]!);
    const { before: kept, after } = survivingFingerprints(fixture!, backupPath, location.databasePath);
    expectCounterAboveStamps(backupPath, location.databasePath);
    for (const [table, before] of Object.entries(kept)) {
      if (table === "change_revisions" || table.startsWith("search_") || DROPPED_TABLES.includes(table)) continue;
      expect({ table, rows: after[table]?.rows, hash: after[table]?.hash }).toEqual({
        table,
        rows: before.rows,
        hash: before.hash,
      });
    }
  });

  it("counts what waits for a page of a 1.7.36 file (schema 46) as the records say, through every write after the upgrade", () => {
    const fixture = fixtures.find(({ schemaVersion: version }) => version === 46)!;
    const { databasePath, directory, roots } = copySample(join(fixtureDirectory, fixture.file));
    const store = openStore({ databasePath, backupDirectory: join(directory, "backups") });
    const db = store.databaseHandle;
    const projectRoot = roots.get("/synthetic/alpha")!;
    const page = { projectRoot, slug: "architecture" };
    const check = (wrote: string) => {
      const { pages } = pagesTruth(db);
      const read = () => {
        const list = store.listKnowledgePages({ projectRoot });
        if (list.outcome !== "knowledge_pages") throw new Error(list.outcome);
        return list.items.map((each) => [each.id, each.newSessionCount, each.lateSessionCount ?? 0]);
      };
      const wanted = pages.map(({ id, after, late }) => [id, after + late, late]);
      expect(read(), `${wrote}, from the records`).toEqual(wanted);
      buildProjections(store);
      expect(pagesHeld(db), wrote).toEqual(pagesTruth(db));
      expect(read(), `${wrote}, from the kept state`).toEqual(wanted);
      return pages[0]!;
    };
    const finalize = (key: string, completedAt: string): string => {
      const saved = store.finalizeSession({
        projectRoot,
        idempotencyKey: key,
        title: `Session ${key}`,
        summary: "Fictional summary.",
        completedAt,
        verification: { status: "passed" },
      });
      if (saved.outcome !== "finalized") throw new Error(saved.outcome);
      return saved.session.id;
    };
    try {
      // The first reads come before the state is ever built.
      const upgraded = check("the upgrade");
      const kept = finalize("kept", "2026-12-03T00:00:00.000Z");
      const voided = finalize("voided", "2026-01-01T00:00:00.000Z");
      expect(check("two Sessions").after).toBe(upgraded.after + 2);
      store.setSessionVoid({ sessionId: voided, voided: true, reason: "Fictional." });
      expect(check("a void").after).toBe(upgraded.after + 1);

      const read = store.getKnowledgePageContext(page);
      if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
      const saved = store.saveKnowledgePage({
        ...page,
        idempotencyKey: "after-upgrade",
        sections: [{ heading: "Modules", content: "Valve driver, revision 3.", sourceSessionIds: [kept] }],
        reviewToken: read.reviewToken,
      });
      expect(saved.outcome).toBe("knowledge_page_saved");
      expect(check("the save")).toMatchObject({ after: 0, late: 0, stale: false, requestedAt: null });
      const late = finalize("late", "2026-01-02T00:00:00.000Z");
      expect(check("a late Session")).toMatchObject({ after: 0, late: 1 });
      store.setSessionVoid({ sessionId: late, voided: true, reason: "Fictional." });
      store.setSessionVoid({ sessionId: kept, voided: true, reason: "Fictional." });
      expect(check("the void of it and of the source")).toMatchObject({ after: 0, late: 0, stale: true });
    } finally {
      store.close();
    }
  });

  it("opens a sample at the latest schema as-is, with no migration and no backup", () => {
    const fixture = fixtures.find((candidate) => candidate.schemaVersion === LATEST_SCHEMA_VERSION);
    if (!fixture) return;
    const location = copyFixture(fixture);
    mkdirSync(location.backupDirectory, { recursive: true });
    const before = migrationRows(location.databasePath);
    const store = openStore(location);
    try {
      expect(store.getDashboardSummary()).toMatchObject({ finalizedSessions: SEEDED_SESSIONS });
    } finally {
      store.close();
    }
    expect(backupFiles(location.backupDirectory)).toEqual([]);
    expect(migrationRows(location.databasePath)).toEqual(before);
    expect(pragmaRows(location.databasePath, "integrity_check")).toEqual([{ integrity_check: "ok" }]);
  });
});
