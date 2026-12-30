import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import {
  PROJECT_DATA_CARRIED_TABLES,
  PROJECT_DATA_IMPORT_STRATEGIES,
  PROJECT_DATA_TABLES,
  type ProjectDataExport,
} from "../../packages/core/src/index.js";
import { projectDataExportTableColumns } from "../../packages/schema/src/index.js";
import { applySchemaMigrations } from "../../packages/storage/src/schema-migrations.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough } from "../helpers/import-paths.js";
import { copyRows } from "../helpers/repro-fixture.js";
import { withExportColumnsOf } from "../helpers/older-schema-export.js";
import { undoMigrationsAfter } from "../helpers/schema-migration-fixture.js";
import { seedProjectDataWorld, type SeededProjectDataWorld } from "./project-data-world.js";
import { everyProject } from "../helpers/every-project.js";
import { uncheckedExport } from "../helpers/unchecked-export.js";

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
  return Object.fromEntries(PROJECT_DATA_CARRIED_TABLES.map((table) => [table, bundle.tables[table].length]));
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
    const bundle = store.exportProjectData(everyProject(store));
    expect(Object.keys(projectDataExportTableColumns).sort()).toEqual([...PROJECT_DATA_TABLES].sort());
    expect(
      PROJECT_DATA_TABLES.filter((table) => !store.databaseHandle.prepare(`SELECT 1 FROM ${table}`).get()),
      "every project-data table needs a row so a new table cannot escape the round trip",
    ).toEqual([]);
    expect(crossProjectLinkCount(bundle)).toBe(3);
    const links = bundle.tables.session_links.map((link) => `${link.session_id}>${link.related_session_id}`);
    expect(links).toContain(`${sessionIds[1][0]}>${sessionIds[0][0]}`);
    expect(links).toContain(`${sessionIds[0][1]}>${sessionIds[1][1]}`);
  });

  it("round-trips an all-project export into an empty database with no conflicts and equal row counts", () => {
    const { store } = seedWorld();
    const bundle = store.exportProjectData(everyProject(store));
    const destination = openStore(":memory:");

    for (const strategy of PROJECT_DATA_IMPORT_STRATEGIES) {
      const preview = destination.previewProjectDataImport({ bundle, strategy });
      expect(total(preview.conflicts), strategy).toBe(0);
      expect(preview.conflictDetails).toEqual([]);
    }
    const result = destination.importProjectData({ bundle });
    expect(total(result.conflicts)).toBe(0);

    const imported = destination.exportProjectData(everyProject(destination));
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
      const bundle = store.exportProjectData(everyProject(store));
      const destination = openStore(":memory:");
      destination.importProjectData({ bundle: store.exportProjectData({ projectIds: [projectIds[0]] }) });
      const before = destination.exportProjectData(everyProject(destination));
      expect(crossProjectLinkCount(before)).toBe(0);

      const preview = destination.previewProjectDataImport({ bundle, strategy });
      expect(total(preview.conflicts)).toBe(0);
      const result = destination.importProjectData({ bundle, strategy });
      expect(total(result.conflicts)).toBe(0);

      const imported = destination.exportProjectData(everyProject(destination));
      expect(rowCounts(imported)).toEqual(rowCounts(bundle));
      expect(crossProjectLinkCount(imported)).toBe(crossProjectLinkCount(bundle));

      const again = destination.importProjectData({ bundle, strategy });
      expect(total(again.conflicts)).toBe(0);
      expect(again.changed).toBe(false);
    },
  );

  it("exports and imports one project as before: links to a Session outside the project are left out", () => {
    const { store, projectIds, sessionIds } = seedWorld();
    const full = store.exportProjectData(everyProject(store));
    const bundle = store.exportProjectData({ projectIds: [projectIds[1]] });
    expect(bundle.tables.session_links).toEqual([]);
    const destination = openStore(":memory:");
    const preview = destination.previewProjectDataImport({ bundle });
    expect(total(preview.conflicts)).toBe(0);
    destination.importProjectData({ bundle });
    expect(destination.exportProjectData(everyProject(destination)).tables.sessions).toHaveLength(sessionIds[1].length);
    expect(full.tables.session_links.length).toBeGreaterThan(0);
  });

  it("still refuses a link to a Session that is neither in the file nor here", () => {
    const { store, projectIds, sessionIds } = seedWorld();
    const bundle = store.exportProjectData({ projectIds: [projectIds[0]] });
    const link = bundle.tables.session_links[0];
    if (!link) throw new Error("Project Alpha has an internal link.");
    link.related_session_id = sessionIds[1][0];
    const preview = openStore(":memory:").previewProjectDataImport({ bundle });
    expect(preview.conflicts.session_links).toBe(1);
    expect(preview.conflictDetails.map((detail) => detail.reason)).toContain(
      "關聯的其中一端 Session 發生衝突或不存在。",
    );
  });

  it("still refuses rows that attach one project's history to another project's parent", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData(everyProject(store));
    const betaKnowledge = bundle.tables.knowledge.find((item) => item.session_id === sessionIds[1][0]);
    const alphaKnowledge = bundle.tables.knowledge.find((item) => item.supersedes_id !== null);
    const decision = bundle.tables.session_decisions.find((item) => item.session_id === sessionIds[0][0]);
    if (!betaKnowledge || !alphaKnowledge || !decision) throw new Error("The fixture has Knowledge and a decision.");
    alphaKnowledge.supersedes_id = betaKnowledge.id ?? null;
    decision.knowledge_id = betaKnowledge.id ?? null;

    const preview = openStore(":memory:").previewProjectDataImport({ bundle });
    expect(preview.conflicts.knowledge).toBeGreaterThan(0);
    expect(preview.conflicts.session_decisions).toBe(1);
    expect(preview.conflictDetails.map((detail) => detail.reason)).toContainEqual(
      // The decision stays out with the rest of its Session, which says why.
      expect.stringMatching(/整筆不匯入：上層資料屬於另一個專案。$/),
    );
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
    const knowledge = store.exportProjectData(everyProject(store)).tables.knowledge;
    const replaced = knowledge.find((item) => knowledge.some((other) => other.supersedes_id === item.id));
    const beta = knowledge.find((item) => item.session_id === sessionIds[1][0]);
    if (!replaced || !beta) throw new Error("The fixture has replaced Alpha Knowledge and cited Beta Knowledge.");
    undoMigrationsAfter(db, 59);
    db.prepare("UPDATE knowledge SET session_id = ? WHERE id = ?").run(sessionIds[1][0], String(replaced.id));
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("UPDATE knowledge SET session_id = 'no-such-session' WHERE id = ?").run(String(beta.id));
    db.exec("PRAGMA foreign_keys = ON");
    // The file the release of schema 59 wrote: its exporter named the columns that schema had.
    const file = withExportColumnsOf(db, () => uncheckedExport(db));
    const upgrade = () => {
      db.exec("BEGIN IMMEDIATE");
      applySchemaMigrations(db, { timeHashes: null });
      db.exec("COMMIT");
      const row = db.prepare("SELECT report FROM schema_migrations WHERE version = 61").get() as { report: string };
      return { bundle: store.exportProjectData(everyProject(store)), report: JSON.parse(row.report) as unknown };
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
    const imported = destination.exportProjectData(everyProject(destination));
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

  /** Each rule row as [origin, who last confirmed it, when], the last two from its report. */
  const held = (knowledge: ReadonlyArray<Record<string, unknown>>, reports: ReadonlyArray<Record<string, unknown>>) => {
    const byRule = new Map(reports.map((report) => [String(report.knowledge_id), report]));
    return confirmations(
      knowledge
        .filter((row) => String(row.id).startsWith("rule-"))
        .map((row) => ({
          ...row,
          last_confirmed_session_id: byRule.get(String(row.id))?.session_id ?? null,
          last_confirmed_at: byRule.get(String(row.id))?.occurred_at ?? null,
        })),
    );
  };

  it("removes a last-confirming Session of another project, or a missing one, with its time on upgrade and import", () => {
    // Round 9 M1 (`rtg9/lastconf.mjs`): the column names a Session too, and 1.7.31 refused such rows on import.
    const { store, projectIds, sessionIds } = seedWorld();
    const db = store.databaseHandle;
    const knowledge = store.exportProjectData(everyProject(store)).tables.knowledge;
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
    const file = withExportColumnsOf(db, () => uncheckedExport(db));
    const alphaFile = withExportColumnsOf(db, () => uncheckedExport(db, [projectIds[0]]));
    const cleared = [String(replaced.id), String(beta.id)];

    // (a) The 1.7.x file into a new database: everything imports, both citations and their times are gone.
    const fromFile = openStore(":memory:");
    const preview = fromFile.previewProjectDataImport({ bundle: file });
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.knowledgeSessionCleared).toBe(2);
    fromFile.importProjectData({ bundle: file });
    const imported = confirmations(fromFile.exportProjectData(everyProject(fromFile)).tables.knowledge);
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
    const upgraded = store.exportProjectData(everyProject(store));
    expect(confirmations(upgraded.tables.knowledge)).toEqual(imported);
    const moved = openStore(":memory:");
    const movedPreview = moved.previewProjectDataImport({ bundle: upgraded });
    expect(total(movedPreview.conflicts)).toBe(0);
    expect(movedPreview.knowledgeSessionCleared).toBeUndefined();
    moved.importProjectData({ bundle: upgraded });
    expect(
      moved
        .exportProjectData(everyProject(moved))
        .tables.knowledge.map((item) => item.id)
        .sort(),
    ).toEqual(knowledge.map((item) => item.id).sort());
  });

  it("removes the same citations on upgrade and on import, and keeps a manual confirmation (graph red team r10 M1)", () => {
    // Every pair of the two columns' kinds of citation, with and without a confirmation time, in each project. A
    // citation stays only when it names a Session of the row's own project, compared as SQLite compares text: an empty
    // id, another case or surrounding spaces name no Session. A removed last-confirming Session takes its time with it;
    // a time without one (a manual confirmation) stays. The expected rows are written out here, so a change to the
    // rule that both paths share fails as surely as one path drifting from the other.
    const { store, projectIds } = seedWorld();
    const db = store.databaseHandle;
    undoMigrationsAfter(db, 59);
    const sessions = db.prepare("SELECT id, project_id FROM sessions").all() as Array<{
      id: string;
      project_id: string;
    }>;
    const template = db.prepare("SELECT * FROM knowledge LIMIT 1").get() as Record<string, unknown>;
    const add = copyRows(db, "knowledge", template);
    const at = "2026-01-01T00:00:00.000Z";
    const kinds = (projectId: string): Array<{ id: string | null; kept: boolean }> => {
      const own = sessions.find((session) => session.project_id === projectId)!.id;
      expect(own.toUpperCase()).not.toBe(own);
      return [
        { id: own, kept: true },
        { id: sessions.find((session) => session.project_id !== projectId)!.id, kept: false },
        { id: "no-such-session", kept: false },
        { id: null, kept: true },
        { id: "", kept: false },
        { id: own.toUpperCase(), kept: false },
        { id: ` ${own} `, kept: false },
      ];
    };
    const expected: Record<string, [unknown, unknown, unknown]> = {};
    db.exec("PRAGMA foreign_keys = OFF");
    for (const projectId of projectIds) {
      kinds(projectId).forEach((origin, i) =>
        kinds(projectId).forEach((confirmedBy, j) =>
          [at, null].forEach((confirmedAt, k) => {
            const id = `rule-${projectId}-${i}-${j}-${k}`;
            add({
              id,
              idempotency_key: id,
              project_id: projectId,
              supersedes_id: null,
              session_id: origin.id,
              last_confirmed_session_id: confirmedBy.id,
              last_confirmed_at: confirmedAt,
            });
            expected[id] = [
              origin.kept ? origin.id : null,
              confirmedBy.kept ? confirmedBy.id : null,
              confirmedBy.kept ? confirmedAt : null,
            ];
          }),
        ),
      );
    }
    db.exec("PRAGMA foreign_keys = ON");
    const ruleRows = (rows: ReadonlyArray<Record<string, unknown>>) =>
      confirmations(rows.filter((row) => String(row.id).startsWith("rule-")));
    const removed = Object.entries(expected).filter(([id, row]) => {
      const original = db.prepare("SELECT session_id, last_confirmed_session_id FROM knowledge WHERE id = ?").get(id);
      return row[0] !== original?.session_id || row[1] !== original?.last_confirmed_session_id;
    }).length;
    // A manual confirmation beside a removed origin is in the matrix (red team r10 M1's missing row).
    expect(expected[`rule-${projectIds[0]}-1-3-0`]).toEqual([null, null, at]);

    // Each file goes through both readers: the App and the CLI stream it, which keeps only the planner's columns on a
    // row and spills the rest to a file (graph red team r11 L2).
    const imported = (file: ProjectDataExport, count: number) =>
      IMPORT_PATHS.map((path) => {
        const destination = openStore(":memory:");
        const input = importInputThrough(path, file);
        const preview = destination.previewProjectDataImport(input);
        expect(total(preview.conflicts)).toBe(0);
        expect(preview.knowledgeSessionCleared).toBe(count);
        destination.importProjectData(input);
        const { tables } = destination.exportProjectData(everyProject(destination));
        return held(tables.knowledge, tables.knowledge_feedback);
      });
    const all = withExportColumnsOf(db, () => uncheckedExport(db));
    const perProject = projectIds.map((projectId) => withExportColumnsOf(db, () => uncheckedExport(db, [projectId])));
    const removedIn = (projectId: string) =>
      Object.keys(expected).filter(
        (id) =>
          id.startsWith(`rule-${projectId}-`) &&
          JSON.stringify(expected[id]) !== JSON.stringify(ruleRows(all.tables.knowledge)[id]),
      ).length;

    // Migration 81 keeps a confirmation as a report; a Session named without a time confirmed nothing.
    const reported = Object.fromEntries(
      Object.entries(expected).map(([id, [origin, by, time]]) => [id, [origin, time ? by : null, time]]),
    );
    expect(imported(all, removed)).toEqual([reported, reported]);
    perProject.forEach((file, index) => {
      const own = Object.fromEntries(
        Object.entries(reported).filter(([id]) => id.startsWith(`rule-${projectIds[index]}-`)),
      );
      expect(imported(file, removedIn(projectIds[index]!))).toEqual([own, own]);
    });
    db.exec("BEGIN IMMEDIATE");
    applySchemaMigrations(db, { timeHashes: null });
    db.exec("COMMIT");
    const rows = (sql: string) => db.prepare(sql).all() as Array<Record<string, unknown>>;
    expect(
      held(
        rows("SELECT id, session_id FROM knowledge"),
        rows("SELECT knowledge_id, session_id, occurred_at FROM knowledge_feedback"),
      ),
    ).toEqual(reported);
    const report = db.prepare("SELECT report FROM schema_migrations WHERE version = 61").get() as { report: string };
    expect(JSON.parse(report.report)).toEqual({ knowledgeSessionCleared: removed });
  });

  it("counts no removed citation where the import takes none away from this database (graph red team r10 L4)", () => {
    const { file, cleared, sessionIds } = legacyWorld();
    const destination = openStore(":memory:");
    expect(destination.importProjectData({ bundle: file }).knowledgeSessionCleared).toBe(2);
    // The same two rows, newer: here one cites nothing (its citation went with the first import), the other was since
    // given a Session of its own project. An origin is set once, so a newer row that lost its own leaves this one.
    const newer = structuredClone(file);
    for (const item of newer.tables.knowledge) {
      if (cleared.includes(String(item.id))) item.updated_at = "2099-01-01T00:00:00.000Z";
    }
    destination.databaseHandle
      .prepare("UPDATE knowledge SET session_id = ? WHERE id = ?")
      .run(sessionIds[1][1], cleared[1]!);
    const preview = destination.previewProjectDataImport({ bundle: newer, strategy: "newer-wins" });
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.updates.knowledge).toBe(2);
    expect(preview.knowledgeSessionCleared).toBeUndefined();
    const result = destination.importProjectData({ bundle: newer, strategy: "newer-wins" });
    expect(result.knowledgeSessionCleared).toBeUndefined();
    expect(cleared.map((id) => citations(destination.exportProjectData(everyProject(destination)))[id])).toEqual([
      null,
      sessionIds[1][1],
    ]);
  });

  it("changes only the column whose citation it removes: a column it keeps keeps the file's text (graph red team r11 L1)", () => {
    // A hand-edited file: Beta's Session id holds a lone surrogate, which SQLite stores as U+FFFD whether the id is a
    // Session's or a citation's. The row's origin cites Alpha (removed); its last confirmation cites that Beta Session
    // (kept). Writing back what SQLite returns for the kept column, rather than leaving it, made it name no Session.
    const { store, projectIds, sessionIds } = seedWorld();
    const file = structuredClone(store.exportProjectData(everyProject(store)));
    const odd = `s\ud800x-${sessionIds[1][0]}`;
    for (const rows of Object.values(file.tables)) {
      for (const row of rows) {
        for (const column of Object.keys(row)) if (row[column] === sessionIds[1][0]) row[column] = odd;
      }
    }
    const item = file.tables.knowledge.find((row) => row.project_id === projectIds[1]);
    if (!item) throw new Error("The fixture has Beta Knowledge.");
    const at = "2026-01-01T00:00:00.000Z";
    Object.assign(item, { session_id: sessionIds[0][0], last_confirmed_session_id: odd, last_confirmed_at: at });
    // Only the files of releases that could write such a citation have it removed.
    file.schemaVersion = 59;
    const destination = openStore(":memory:");
    const preview = destination.previewProjectDataImport({ bundle: file });
    expect(preview.conflictDetails).toEqual([]);
    expect(preview.knowledgeSessionCleared).toBe(1);
    destination.importProjectData({ bundle: file });
    expect(
      destination.databaseHandle
        .prepare(
          `SELECT k.session_id, f.occurred_at AS last_confirmed_at, s.project_id
             FROM knowledge k LEFT JOIN knowledge_feedback f ON f.knowledge_id = k.id
             LEFT JOIN sessions s ON s.id = f.session_id WHERE k.id = ?`,
        )
        .get(String(item.id)),
    ).toEqual({ session_id: null, last_confirmed_at: at, project_id: projectIds[1] });
  });

  it("imports a 1.4-1.7.x single-project file whose Knowledge cites another project's Session the same way", () => {
    const { store, projectIds, cleared } = legacyWorld();
    const file = withExportColumnsOf(store.databaseHandle, () =>
      uncheckedExport(store.databaseHandle, [projectIds[0]]),
    );
    const destination = openStore(":memory:");
    const preview = destination.previewProjectDataImport({ bundle: file });
    expect(total(preview.conflicts)).toBe(0);
    expect(preview.knowledgeSessionCleared).toBe(1);
    destination.importProjectData({ bundle: file });
    expect(citations(destination.exportProjectData(everyProject(destination)))[cleared[0]!]).toBeNull();
  });

  it("still refuses Knowledge whose Session this database holds under another project (an ID clash, not old data)", () => {
    const { store, sessionIds } = seedWorld();
    const file = store.exportProjectData(everyProject(store));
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
    // As on a computer that never had the item, not one that deleted it.
    db.exec("DELETE FROM deletion_record");
    const preview = destination.previewProjectDataImport({ bundle: file });
    expect(preview.knowledgeSessionCleared).toBeUndefined();
    // The Session is refused as another project's own, and the Knowledge with it.
    expect(new Set(preview.conflictDetails.map(({ table, reason }) => [table, reason].join(": ")))).toEqual(
      new Set([
        "sessions: 相同 ID 的既有資料屬於另一個專案或上層資料，不會被覆寫。",
        "knowledge: 關聯的 Session 發生衝突或不存在。",
      ]),
    );
  });

  it("does not let a same-ID link move to another owning Session", () => {
    const { store, sessionIds } = seedWorld();
    const bundle = store.exportProjectData(everyProject(store));
    const destination = openStore(":memory:");
    destination.importProjectData({ bundle });
    const moved = structuredClone(bundle);
    const link = moved.tables.session_links.find((item) => item.session_id === sessionIds[0][1]);
    if (!link) throw new Error("The fixture links Alpha to Beta.");
    link.session_id = sessionIds[1][1];
    link.related_session_id = sessionIds[0][0];
    // Newer than the destination's copy, imported today.
    link.created_at = new Date(Date.UTC(new Date().getUTCFullYear() + 1, 0, 1)).toISOString();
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
      const columns = Object.keys(row).filter(
        (name) => !["row_key", "walk_seq", "change_seq", "content_seq", "vv"].includes(name),
      );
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
