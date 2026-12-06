import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_IMPORT_STRATEGIES,
  PROJECT_DATA_TABLES,
  type ProjectDataExport,
} from "../../packages/core/src/index.js";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { clearForeignSessionCitations } from "../../packages/storage/src/knowledge-own-session.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { seedProjectDataWorld, type SeededProjectDataWorld } from "./project-data-world.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) {
    store.close();
  }
  for (const directory of tempDirs.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

function openStore(location: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(location);
  stores.push(store);
  return store;
}

function seedWorld(): SeededProjectDataWorld {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-cross-project-"));
  tempDirs.push(root);
  const world = seedProjectDataWorld(root);
  stores.push(world.store);
  return world;
}

function total(counts: Record<string, number | undefined>): number {
  return Object.values(counts).reduce<number>((sum, count) => sum + (count ?? 0), 0);
}

function rowCounts(bundle: ProjectDataExport): Record<string, number> {
  return Object.fromEntries(PROJECT_DATA_TABLES.map((table) => [table, bundle.tables[table].length]));
}

function crossProjectLinkCount(bundle: ProjectDataExport): number {
  const owner = new Map(bundle.tables.sessions.map((session) => [String(session.id), session.project_id]));
  return bundle.tables.session_links.filter(
    (link) => owner.get(String(link.session_id)) !== owner.get(String(link.related_session_id)),
  ).length;
}

describe("importing project data with cross-project references", () => {
  it("seeds every project-data table and a cross-project link in both directions", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData({ type: "all" });
    expect(Object.keys(projectDataExportTableColumns).sort()).toEqual([...PROJECT_DATA_TABLES].sort());
    expect(
      PROJECT_DATA_TABLES.filter((table) => bundle.tables[table].length === 0),
      "every project-data table needs a row so a new table cannot escape the round trip",
    ).toEqual([]);
    expect(crossProjectLinkCount(bundle)).toBe(3);
    const links = bundle.tables.session_links.map((link) => `${link.session_id}>${link.related_session_id}`);
    expect(links).toContain(`${sessionIds[1][0]}>${sessionIds[0][0]}`);
    expect(links).toContain(`${sessionIds[0][1]}>${sessionIds[1][1]}`);
  });

  it("round-trips an all-project export into an empty database with no conflicts and equal row counts", () => {
    const { store } = seedWorld();
    const bundle = store.exportProjectData({ type: "all" });
    const destination = openStore(":memory:");

    for (const strategy of PROJECT_DATA_IMPORT_STRATEGIES) {
      const preview = destination.previewProjectDataImport({ bundle, strategy });
      expect(total(preview.conflicts), strategy).toBe(0);
      expect(preview.conflictDetails).toEqual([]);
    }
    const result = destination.importProjectData({ bundle });
    expect(total(result.conflicts)).toBe(0);

    const imported = destination.exportProjectData({ type: "all" });
    expect(rowCounts(imported)).toEqual(rowCounts(bundle));
    expect(crossProjectLinkCount(imported)).toBe(crossProjectLinkCount(bundle));
    expect(imported.tables.session_links.map((link) => link.id).sort()).toEqual(
      bundle.tables.session_links.map((link) => link.id).sort(),
    );
  });

  it.each(PROJECT_DATA_IMPORT_STRATEGIES)(
    "imports the rest of an all-project export into a database that already holds one project (%s)",
    (strategy) => {
      const { store, projectIds } = seedWorld();
      const bundle = store.exportProjectData({ type: "all" });
      const destination = openStore(":memory:");
      destination.importProjectData({ bundle: store.exportProjectData({ type: "project", projectId: projectIds[0] }) });
      const before = destination.exportProjectData({ type: "all" });
      expect(crossProjectLinkCount(before)).toBe(0);

      const preview = destination.previewProjectDataImport({ bundle, strategy });
      expect(total(preview.conflicts)).toBe(0);
      const result = destination.importProjectData({ bundle, strategy });
      expect(total(result.conflicts)).toBe(0);

      const imported = destination.exportProjectData({ type: "all" });
      expect(rowCounts(imported)).toEqual(rowCounts(bundle));
      expect(crossProjectLinkCount(imported)).toBe(crossProjectLinkCount(bundle));

      const again = destination.importProjectData({ bundle, strategy });
      expect(total(again.conflicts)).toBe(0);
      expect(again.changed).toBe(false);
    },
  );

  it("exports and imports one project as before: links to a Session outside the project are left out", () => {
    const { store, projectIds, sessionIds } = seedWorld();
    const full = store.exportProjectData({ type: "all" });
    const bundle = store.exportProjectData({ type: "project", projectId: projectIds[1] });
    expect(bundle.tables.session_links).toEqual([]);
    const destination = openStore(":memory:");
    const preview = destination.previewProjectDataImport({ bundle });
    expect(total(preview.conflicts)).toBe(0);
    destination.importProjectData({ bundle });
    expect(destination.exportProjectData({ type: "all" }).tables.sessions).toHaveLength(sessionIds[1].length);
    expect(full.tables.session_links.length).toBeGreaterThan(0);
  });

  it("still refuses a single-project file whose link points outside the exported Sessions", () => {
    const { store, projectIds, sessionIds } = seedWorld();
    const bundle = store.exportProjectData({ type: "project", projectId: projectIds[0] });
    const link = bundle.tables.session_links[0];
    if (!link) throw new Error("Project Alpha has an internal link.");
    link.related_session_id = sessionIds[1][0];
    const preview = openStore(":memory:").previewProjectDataImport({ bundle });
    expect(preview.conflicts.session_links).toBe(1);
    expect(preview.conflictDetails.map((detail) => detail.reason)).toContain(
      "Session 關聯的兩端都必須包含在匯入範圍內。",
    );
  });

  it("still refuses rows that attach one project's history to another project's parent", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData({ type: "all" });
    const betaKnowledge = bundle.tables.knowledge.find((item) => item.session_id === sessionIds[1][0]);
    const alphaKnowledge = bundle.tables.knowledge.find((item) => item.supersedes_id !== null);
    const decision = bundle.tables.session_decisions.find((item) => item.session_id === sessionIds[0][0]);
    if (!betaKnowledge || !alphaKnowledge || !decision) throw new Error("The fixture has Knowledge and a decision.");
    alphaKnowledge.supersedes_id = betaKnowledge.id ?? null;
    decision.knowledge_id = betaKnowledge.id ?? null;

    const preview = openStore(":memory:").previewProjectDataImport({ bundle });
    expect(preview.conflicts.knowledge).toBeGreaterThan(0);
    expect(preview.conflicts.session_decisions).toBe(1);
    expect(preview.conflictDetails.map((detail) => detail.reason)).toContain("上層資料屬於另一個專案。");
  });

  /**
   * A 1.4-1.7.x database: Alpha's replaced Knowledge cites Beta's Session (the shape imports of 1.4-1.6 left) and Beta's
   * Knowledge cites a Session that does not exist (left with foreign keys off). Migration 61 is undone so the rows can be
   * written; the export of this database is the file 1.7.x writes, and finishing the migrations is the upgrade in place.
   */
  function legacyWorld() {
    const world = seedWorld();
    const { store, sessionIds } = world;
    const db = store.databaseHandle;
    const knowledge = store.exportProjectData({ type: "all" }).tables.knowledge;
    const replaced = knowledge.find((item) => knowledge.some((other) => other.supersedes_id === item.id));
    const beta = knowledge.find((item) => item.session_id === sessionIds[1][0]);
    if (!replaced || !beta) throw new Error("The fixture has replaced Alpha Knowledge and cited Beta Knowledge.");
    undoMigrationsAfter(db, 59);
    db.prepare("UPDATE knowledge SET session_id = ? WHERE id = ?").run(sessionIds[1][0], String(replaced.id));
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("UPDATE knowledge SET session_id = 'no-such-session' WHERE id = ?").run(String(beta.id));
    db.exec("PRAGMA foreign_keys = ON");
    const file = store.exportProjectData({ type: "all" });
    const upgrade = () => {
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db, { timeHashes: null });
      db.exec("COMMIT");
      const row = db.prepare("SELECT report FROM schema_migrations WHERE version = 61").get() as { report: string };
      return { bundle: store.exportProjectData({ type: "all" }), report: JSON.parse(row.report) as unknown };
    };
    return { ...world, file, upgrade, cleared: [String(replaced.id), String(beta.id)] };
  }

  const citations = (bundle: ProjectDataExport) =>
    Object.fromEntries(bundle.tables.knowledge.map((item) => [String(item.id), item.session_id ?? null]));

  it("imports a 1.4-1.7.x file as the upgrade in place keeps it: the citation goes, the Knowledge stays (migration 61)", () => {
    const { file, upgrade, cleared } = legacyWorld();
    expect(cleared.map((id) => citations(file)[id])).not.toContain(null);
    const destination = openStore(":memory:");
    const preview = destination.previewProjectDataImport({ bundle: file });
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.knowledgeSessionCleared).toBe(2);
    const result = destination.importProjectData({ bundle: file, expectedPlanDigest: preview.planDigest });
    expect(result.knowledgeSessionCleared).toBe(2);
    const imported = destination.exportProjectData({ type: "all" });
    const { bundle: upgraded, report } = upgrade();
    expect(report).toEqual({ knowledgeSessionCleared: 2 });
    // The same Knowledge, the same citations, the same replacement chain and audit on both paths.
    expect(citations(imported)).toEqual(citations(upgraded));
    for (const id of cleared) expect(citations(imported)[id]).toBeNull();
    for (const table of ["knowledge", "knowledge_audit", "knowledge_feedback", "session_decisions"] as const) {
      expect(imported.tables[table].map((row) => row.id).sort(), table).toEqual(
        upgraded.tables[table].map((row) => row.id).sort(),
      );
    }
    expect(imported.tables.knowledge.filter((item) => item.supersedes_id !== null)).toHaveLength(
      upgraded.tables.knowledge.filter((item) => item.supersedes_id !== null).length,
    );
    // Importing the file again changes nothing, and so reports no removed citation (graph red team round 9 L1).
    const again = destination.previewProjectDataImport({ bundle: file });
    expect(total(again.conflicts)).toBe(0);
    expect(again.writesData).toBe(false);
    expect(again.knowledgeSessionCleared).toBeUndefined();
  });

  /** The three columns the rule may change, per Knowledge id. */
  const confirmations = (rows: ReadonlyArray<Record<string, unknown>>) =>
    Object.fromEntries(
      rows.map((item) => [
        String(item.id),
        [item.session_id ?? null, item.last_confirmed_session_id ?? null, item.last_confirmed_at ?? null],
      ]),
    );

  it("removes a last-confirming Session of another project, or a missing one, with its time on upgrade and import", () => {
    // Round 9 M1 (`rtg9/lastconf.mjs`): the column names a Session too, and 1.7.31 refused such rows on import.
    const { store, projectIds, sessionIds } = seedWorld();
    const db = store.databaseHandle;
    const knowledge = store.exportProjectData({ type: "all" }).tables.knowledge;
    const replaced = knowledge.find((item) => knowledge.some((other) => other.supersedes_id === item.id));
    const beta = knowledge.find((item) => item.project_id === projectIds[1]);
    if (!replaced || !beta) throw new Error("The fixture has replaced Alpha Knowledge and Beta Knowledge.");
    const at = "2026-01-01T00:00:00.000Z";
    undoMigrationsAfter(db, 59);
    db.prepare("UPDATE knowledge SET last_confirmed_session_id = ?, last_confirmed_at = ? WHERE id = ?").run(
      sessionIds[1][0],
      at,
      String(replaced.id),
    );
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare(
      "UPDATE knowledge SET last_confirmed_session_id = 'no-such-session', last_confirmed_at = ? WHERE id = ?",
    ).run(at, String(beta.id));
    db.exec("PRAGMA foreign_keys = ON");
    const file = store.exportProjectData({ type: "all" });
    const alphaFile = store.exportProjectData({ type: "project", projectId: projectIds[0] });
    const cleared = [String(replaced.id), String(beta.id)];

    // (a) The 1.7.x file into a new database: everything imports, both citations and their times are gone.
    const fromFile = openStore(":memory:");
    const preview = fromFile.previewProjectDataImport({ bundle: file });
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.knowledgeSessionCleared).toBe(2);
    fromFile.importProjectData({ bundle: file });
    const imported = confirmations(fromFile.exportProjectData({ type: "all" }).tables.knowledge);
    for (const id of cleared) expect(imported[id]?.slice(1)).toEqual([null, null]);
    // (a') One project's file.
    const fromAlpha = openStore(":memory:");
    const alphaPreview = fromAlpha.previewProjectDataImport({ bundle: alphaFile });
    expect(total(alphaPreview.conflicts)).toBe(0);
    expect(alphaPreview.knowledgeSessionCleared).toBe(1);

    // (b) Upgraded in place: the same rows, and its own export moves to another 1.8 whole.
    db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(db, { timeHashes: null });
    db.exec("COMMIT");
    const report = db.prepare("SELECT report FROM schema_migrations WHERE version = 61").get() as { report: string };
    expect(JSON.parse(report.report)).toEqual({ knowledgeSessionCleared: 2 });
    const upgraded = store.exportProjectData({ type: "all" });
    expect(confirmations(upgraded.tables.knowledge)).toEqual(imported);
    const moved = openStore(":memory:");
    const movedPreview = moved.previewProjectDataImport({ bundle: upgraded });
    expect(total(movedPreview.conflicts)).toBe(0);
    expect(movedPreview.knowledgeSessionCleared).toBeUndefined();
    moved.importProjectData({ bundle: upgraded });
    expect(
      moved
        .exportProjectData({ type: "all" })
        .tables.knowledge.map((item) => item.id)
        .sort(),
    ).toEqual(knowledge.map((item) => item.id).sort());
  });

  it("removes the same citations from the database (migration 61, SQL) as from its export files (the importer, JS)", () => {
    // In each project, one Knowledge row per pair of the two columns' four kinds of citation: its own project's
    // Session, another project's, a missing one, or none. The upgrade and the shared function must agree on every row.
    const { store, projectIds } = seedWorld();
    const db = store.databaseHandle;
    undoMigrationsAfter(db, 59);
    const sessions = db.prepare("SELECT id, project_id FROM sessions").all() as Array<{
      id: string;
      project_id: string;
    }>;
    const template = db.prepare("SELECT * FROM knowledge LIMIT 1").get() as Record<string, unknown>;
    const add = copyRows(db, "knowledge", template);
    const kinds = (projectId: string): Array<string | null> => [
      sessions.find((session) => session.project_id === projectId)!.id,
      sessions.find((session) => session.project_id !== projectId)!.id,
      "no-such-session",
      null,
    ];
    db.exec("PRAGMA foreign_keys = OFF");
    for (const projectId of projectIds) {
      kinds(projectId).forEach((origin, i) =>
        kinds(projectId).forEach((confirmedBy, j) => {
          const id = `rule-${projectId}-${i}-${j}`;
          add({
            id,
            idempotency_key: id,
            project_id: projectId,
            supersedes_id: null,
            session_id: origin,
            last_confirmed_session_id: confirmedBy,
            last_confirmed_at: confirmedBy ? "2026-01-01T00:00:00.000Z" : null,
          });
        }),
      );
    }
    db.exec("PRAGMA foreign_keys = ON");

    const all = store.exportProjectData({ type: "all" });
    const fromAll = clearForeignSessionCitations(
      all.tables.knowledge,
      new Map(all.tables.sessions.map((session) => [session.id, session.project_id])),
    );
    const perProject = projectIds.flatMap((projectId) => {
      const file = store.exportProjectData({ type: "project", projectId });
      clearForeignSessionCitations(
        file.tables.knowledge,
        new Map(file.tables.sessions.map((session) => [session.id, session.project_id])),
      );
      return file.tables.knowledge;
    });
    db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(db, { timeHashes: null });
    db.exec("COMMIT");
    const upgraded = confirmations(
      db.prepare("SELECT id, session_id, last_confirmed_session_id, last_confirmed_at FROM knowledge").all() as Array<
        Record<string, unknown>
      >,
    );
    expect(confirmations(all.tables.knowledge)).toEqual(upgraded);
    expect(confirmations(perProject)).toEqual(upgraded);
    const report = db.prepare("SELECT report FROM schema_migrations WHERE version = 61").get() as { report: string };
    expect(JSON.parse(report.report)).toEqual({ knowledgeSessionCleared: fromAll.length });
    expect(fromAll.length).toBeGreaterThan(0);
  });

  it("imports a 1.4-1.7.x single-project file whose Knowledge cites another project's Session the same way", () => {
    const { store, projectIds, cleared } = legacyWorld();
    const file = store.exportProjectData({ type: "project", projectId: projectIds[0] });
    const destination = openStore(":memory:");
    const preview = destination.previewProjectDataImport({ bundle: file });
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.knowledgeSessionCleared).toBe(1);
    destination.importProjectData({ bundle: file });
    expect(citations(destination.exportProjectData({ type: "all" }))[cleared[0]!]).toBeNull();
  });

  it("still refuses Knowledge whose Session this database holds under another project (an ID clash, not old data)", () => {
    const { store, sessionIds } = seedWorld();
    const file = store.exportProjectData({ type: "all" });
    const destination = openStore(":memory:");
    destination.importProjectData({ bundle: file });
    // The same Session ID now belongs to Beta here: the file's Alpha Knowledge citing it is consistent in the file.
    const db = destination.databaseHandle;
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("UPDATE sessions SET project_id = (SELECT project_id FROM sessions WHERE id = ?) WHERE id = ?").run(
      sessionIds[1][0],
      sessionIds[0][0],
    );
    db.prepare("DELETE FROM knowledge WHERE session_id = ?").run(sessionIds[0][0]);
    db.exec("PRAGMA foreign_keys = ON");
    const preview = destination.previewProjectDataImport({ bundle: file });
    expect(preview.knowledgeSessionCleared).toBeUndefined();
    expect(
      preview.conflictDetails.some(
        (detail) => detail.table === "knowledge" && detail.reason === "上層資料屬於另一個專案。",
      ),
    ).toBe(true);
  });

  it("does not let a same-ID link move to another owning Session", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData({ type: "all" });
    const destination = openStore(":memory:");
    destination.importProjectData({ bundle });
    const moved = structuredClone(bundle);
    const link = moved.tables.session_links.find((item) => item.session_id === sessionIds[0][1]);
    if (!link) throw new Error("The fixture links Alpha to Beta.");
    link.session_id = sessionIds[1][1];
    link.related_session_id = sessionIds[0][0];
    link.created_at = "2030-01-01T00:00:00.000Z";
    const preview = destination.previewProjectDataImport({ bundle: moved, strategy: "newer-wins" });
    expect(preview.updates.session_links ?? 0).toBe(0);
    expect(total(preview.conflicts)).toBeGreaterThan(0);
  });
});

describe("the data revision counter", () => {
  it("moves exactly one step for one insert, one update and one delete of a row of every project data table", () => {
    const { store } = seedWorld();
    const db = (store as unknown as { db: DatabaseSync }).db;
    const counter = () =>
      (db.prepare("SELECT data_revision FROM change_revisions").get() as { data_revision: number }).data_revision;
    /** A write a table refuses must leave the counter where it was; the steps of a write that runs are reported. */
    const measure = (write: () => void): number | "refused" => {
      const before = counter();
      try {
        write();
      } catch {
        expect(counter()).toBe(before);
        return "refused";
      }
      return counter() - before;
    };
    // Rows are written one at a time with nothing cascading: what is measured is each table's own triggers.
    db.exec("PRAGMA foreign_keys = OFF");
    const steps: Record<
      string,
      { update: number | "refused"; delete: number | "refused"; insert: number | "refused" }
    > = {};
    for (const table of PROJECT_DATA_TABLES) {
      const row = db.prepare(`SELECT rowid AS row_key, * FROM "${table}" LIMIT 1`).get() as Record<string, unknown>;
      const key = row.row_key as number;
      const column = projectDataExportTableColumns[table][0]!;
      // Stamps are the database's to assign; every other stored column goes back as it was.
      const columns = Object.keys(row).filter((name) => !["row_key", "walk_seq", "change_seq"].includes(name));
      const insert = (values: Record<string, unknown>) =>
        db
          .prepare(
            `INSERT INTO "${table}" (${columns.map((name) => `"${name}"`).join(", ")})
             VALUES (${columns.map(() => "?").join(", ")})`,
          )
          .run(...(columns.map((name) => values[name]) as never[]));
      const update = measure(() =>
        db.prepare(`UPDATE "${table}" SET "${column}" = "${column}" WHERE rowid = ?`).run(key),
      );
      const deleted = measure(() => db.prepare(`DELETE FROM "${table}" WHERE rowid = ?`).run(key));
      // A row the table keeps is copied under a new ID instead of written back.
      const inserted = measure(() => insert(deleted === "refused" ? { ...row, id: `${String(row.id)}-copy` } : row));
      steps[table] = { update, delete: deleted, insert: inserted };
    }
    db.exec("PRAGMA foreign_keys = ON");
    expect(Object.keys(steps).sort()).toEqual([...PROJECT_DATA_TABLES].sort());
    const refusals = { outstanding_item_events: { update: "refused", delete: "refused", insert: 1 } };
    expect(
      Object.entries(steps).filter(([table, moved]) => {
        const expected = refusals[table as keyof typeof refusals] ?? { update: 1, delete: 1, insert: 1 };
        return JSON.stringify(moved) !== JSON.stringify(expected);
      }),
    ).toEqual([]);
  });
});
