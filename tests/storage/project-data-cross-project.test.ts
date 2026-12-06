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
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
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

  it("refuses Knowledge whose Session belongs to another project (the graph walk lists Knowledge under its Session)", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData({ type: "all" });
    const alphaKnowledge = bundle.tables.knowledge.find((item) => item.session_id === sessionIds[0][0]);
    if (!alphaKnowledge) throw new Error("The fixture has Knowledge cited from an Alpha Session.");
    alphaKnowledge.session_id = sessionIds[1][0];
    const preview = openStore(":memory:").previewProjectDataImport({ bundle });
    expect(preview.conflicts.knowledge).toBeGreaterThan(0);
    expect(
      preview.conflictDetails.some(
        (detail) => detail.table === "knowledge" && detail.reason === "上層資料屬於另一個專案。",
      ),
    ).toBe(true);
  });

  it("imports a file of 1.4-1.6 shape without the Knowledge that cites another project's Session (migration 61)", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData({ type: "all" });
    const crossing = bundle.tables.knowledge.find((item) => item.session_id === sessionIds[0][0]);
    if (!crossing) throw new Error("The fixture has Knowledge cited from an Alpha Session.");
    crossing.session_id = sessionIds[1][0];
    const destination = openStore(":memory:");
    destination.importProjectData({ bundle });
    const imported = destination.exportProjectData({ type: "all" }).tables;
    // The row is refused, never written with the citation (the database refuses that too) or without it.
    expect(imported.knowledge.map((item) => item.id)).not.toContain(crossing.id);
    expect(imported.knowledge).toHaveLength(
      bundle.tables.knowledge.filter((item) => item.id !== crossing.id && item.supersedes_id !== crossing.id).length,
    );
    expect(imported.sessions).toHaveLength(bundle.tables.sessions.length);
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
