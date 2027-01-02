// Gate B rows that had no test (C4 list): B12 (restart in another zone), B23 (a summary's scope is its request's), B24
// (source list without zone rules), B25 (the upgrade is a function of the file; a 1.7 backup into its own upgraded
// database).
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { copyOf17Database, export17 } from "../helpers/time-hash-fixture.js";
import { everyProject } from "../helpers/every-project.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];
const zone = process.env.TZ;

afterEach(() => {
  vi.useRealTimers();
  if (zone === undefined) delete process.env.TZ;
  else process.env.TZ = zone;
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const T0 = Date.UTC(2026, 11, 1);
const handle = (store: WorkIntelligenceStore) => (store as unknown as { db: DatabaseSync }).db;
type Rows = Record<string, Array<Record<string, unknown>>>;
const rowsOf = (bundle: ProjectDataExport) => bundle.tables as unknown as Rows;

function workspace(): string {
  const directory = makeTemporaryDirectory("wi-phase1-close-");
  directories.push(directory);
  return directory;
}

function open(path = ":memory:", backups?: string): WorkIntelligenceStore {
  const store = new WorkIntelligenceStore(path, backups ? { backup: { directory: backups } } : {});
  stores.push(store);
  return store;
}

function close(store: WorkIntelligenceStore): void {
  stores.splice(stores.indexOf(store), 1);
  store.close();
}

function tracked(root: string, path?: string) {
  mkdirSync(root, { recursive: true });
  const store = open(path);
  const project = store.addProject("Synthetic orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, db: handle(store), projectId: project.id };
}

function publish(store: WorkIntelligenceStore, projectId: string, date: string, timeZone: string): string {
  const created = store.createReportSynthesisRequest({ period: "day", date, timeZone, projectId });
  if (created.outcome !== "report_synthesis_request") throw new Error(created.outcome);
  const saved = store.saveReportSummary({
    requestId: created.request.id,
    title: "Synthetic day",
    executiveSummary: "A synthetic day.",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [],
    generatedByAgent: "claude",
    promptVersion: "report-synthesis-v2",
  });
  if (saved.outcome !== "report_summary_saved") throw new Error(saved.outcome);
  return saved.summary.id;
}

const dump = (db: DatabaseSync, tables: readonly string[]) =>
  Object.fromEntries(
    tables.map((table) => [
      table,
      db
        .prepare(`SELECT * FROM "${table}"`)
        .all()
        .map((row) => JSON.stringify(row))
        .sort(),
    ]),
  );

function allTables(db: DatabaseSync): string[] {
  return (
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql NOT LIKE '%VIRTUAL%' ORDER BY name",
      )
      .all() as Array<{ name: string }>
  ).map((row) => row.name);
}

describe("reports without a recorded zone (B12)", () => {
  it("gives the same summary after a restart in another zone, and writes nothing", () => {
    const here = workspace();
    const root = join(here, "orchard");
    const path = join(here, "data.sqlite");
    const { store: target, projectId } = tracked(root, path);
    const id = publish(target, projectId, "2026-03-08", "UTC");
    // As the upgrade leaves a report of 1.7.
    handle(target)
      .exec(`UPDATE report_synthesis_requests SET calendar_json = NULL, calendar_key = NULL, time_zone = NULL;
      UPDATE report_summaries SET calendar_key = NULL;`);
    const tables = ["report_synthesis_requests", "report_summaries", "report_summary_replacements"];
    const before = JSON.stringify(dump(handle(target), tables));
    const revision = JSON.stringify(handle(target).prepare("SELECT * FROM change_revisions").all());
    close(target);
    for (const name of ["Pacific/Kiritimati", "America/Los_Angeles", "Asia/Kolkata"]) {
      process.env.TZ = name;
      expect(new Intl.DateTimeFormat().resolvedOptions().timeZone).toMatch(/Kiritimati|Los_Angeles|Kolkata|Calcutta/);
      const store = open(path);
      const listed = store.listReportSummaries({ period: "day", date: "2026-03-08" });
      expect(listed, name).toMatchObject({ summaries: [{ id }] });
      const listedProject = store.listProjects()[0]!.id;
      const state = store.getReportSynthesisState({ period: "day", date: "2026-03-08", projectId: listedProject });
      expect(state, name).toMatchObject({ summary: { id } });
      expect(JSON.stringify(dump(handle(store), tables)), name).toBe(before);
      expect(JSON.stringify(handle(store).prepare("SELECT * FROM change_revisions").all()), name).toBe(revision);
      close(store);
    }
  });
});

describe("a request's stored calendar (B24)", () => {
  it("lists a request's sources without a zone rule", () => {
    const root = join(workspace(), "orchard");
    const { store, projectId } = tracked(root);
    for (const [key, at] of [
      ["in", "2026-01-01T17:00:00.000Z"],
      ["out", "2026-01-02T17:00:00.000Z"],
    ] as const)
      store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: key,
        summary: "Synthetic.",
        completedAt: at,
      });
    const created = store.createReportSynthesisRequest({
      period: "day",
      date: "2026-01-02",
      timeZone: "Asia/Taipei",
      projectId,
    });
    if (created.outcome !== "report_synthesis_request") throw new Error(created.outcome);
    const spy = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(() => {
      throw new Error("zone rules were read");
    });
    try {
      const context = store.getReportSynthesisContext({ requestId: created.request.id });
      if (context.outcome !== "report_context") throw new Error(context.outcome);
      expect(JSON.stringify(context)).toContain('"in"');
      expect(JSON.stringify(context)).not.toContain('"out"');
    } finally {
      spy.mockRestore();
    }
  });
});

describe("a summary's scope is its request's (B23)", () => {
  it("publishes with the scope its request row holds", () => {
    const { store, db, projectId } = tracked(join(workspace(), "orchard"));
    const id = publish(store, projectId, "2026-01-02", "Asia/Taipei");
    const columns = "period, range_from, range_to, project_id, calendar_key";
    expect(db.prepare(`SELECT ${columns} FROM report_summaries WHERE id = ?`).get(id)).toEqual(
      db.prepare(`SELECT ${columns} FROM report_synthesis_requests`).get(),
    );
  });
});

describe("the upgrade is a function of the file (B25)", () => {
  it("gives equal tables under two host zones", () => {
    const results = ["Pacific/Kiritimati", "America/Los_Angeles"].map((name) => {
      const { databasePath, directory, roots } = copyOf17Database();
      const raw = new DatabaseSync(databasePath);
      seedLegacyReports(raw);
      raw.close();
      process.env.TZ = name;
      vi.useFakeTimers({ toFake: ["Date"], now: T0 });
      const store = open(databasePath, join(directory, "backups"));
      const db = handle(store);
      const text = Object.entries(dump(db, allTables(db)))
        .flat(2)
        .join("\n")
        // Each upgraded copy is a computer of its own and counts its changes under its own code.
        .replaceAll(String(db.prepare("SELECT author FROM change_revisions").get()!.author), "<author>");
      close(store);
      vi.useRealTimers();
      // The copies differ only in their temporary folders, spelled in a row's JSON as `JSON.stringify` spells them.
      return [...roots.values()].reduce(
        (all, root) => all.replaceAll(JSON.stringify(root).slice(1, -1), "<root>"),
        text,
      );
    });
    expect(results[1]).toBe(results[0]);
  });

  it.each(IMPORT_PATHS)("takes a 1.7 export into its own upgraded database: no conflict, no change (%s)", (path) => {
    const copy = copyOf17Database();
    const raw = new DatabaseSync(copy.databasePath);
    const reports = seedLegacyReports(raw);
    // Standard times throughout: a stored hash over an offset time is rewritten once by the upgrade (B30).
    const standard = (text: string) => text.replaceAll("2026-01-01T08:00:00+08:00", "2026-01-01T00:00:00.000Z");
    raw.exec(`UPDATE sessions SET completed_at = '2026-01-01T00:00:00.000Z' WHERE completed_at LIKE '%+08:00';
      UPDATE knowledge SET last_confirmed_at = '2026-01-01T00:00:00.000Z' WHERE last_confirmed_at LIKE '%+08:00';`);
    raw.close();
    const bundle = JSON.parse(standard(JSON.stringify(export17(copy)))) as ProjectDataExport;
    rowsOf(bundle).report_synthesis_requests = reports.requests;
    rowsOf(bundle).report_summaries = reports.summaries;
    const store = open(copy.databasePath, join(copy.directory, "backups"));
    const before = JSON.stringify(rowsOf(store.exportProjectData(everyProject(store))));
    const result = importThrough(path, store, bundle);
    if (result.outcome !== "project_data_imported") throw new Error(result.outcome);
    const sum = (counts: object) => Object.values(counts).reduce((all: number, n) => all + Number(n), 0);
    expect({
      conflicts: sum(result.conflicts),
      additions: sum(result.additions),
      updates: sum(result.updates),
      changed: result.changed,
    }).toEqual({
      conflicts: 0,
      additions: 0,
      updates: 0,
      changed: false,
    });
    expect(JSON.stringify(rowsOf(store.exportProjectData(everyProject(store))))).toBe(before);
    const listed = store.listReportSummaries({ period: "day", date: "2026-03-08" });
    if (listed.outcome !== "report_summaries") throw new Error(listed.outcome);
    expect(listed.summaries.map((summary) => [summary.id, summary.calendarKey, summary.timeZone])).toEqual([
      ["legacy-new", undefined, undefined],
    ]);
  });
});

/** Report rows 1.7 stored (no zone, one current flag), written into its database and returned as its export holds them. */
function seedLegacyReports(db: DatabaseSync) {
  const projectId = (db.prepare("SELECT id FROM projects").get() as { id: string }).id;
  const insert = (table: string, row: Record<string, string | number | null>) => {
    const columns = Object.keys(row);
    db.prepare(`INSERT INTO ${table} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`).run(
      ...Object.values(row),
    );
    return { ...(db.prepare(`SELECT * FROM ${table} WHERE id = ?`).get(row.id!) as Record<string, unknown>) };
  };
  const requests = [
    ["r-old", "completed"],
    ["r-new", "completed"],
    ["r-open", "pending"],
  ].map(([id, status], index) =>
    insert("report_synthesis_requests", {
      id: id!,
      idempotency_key: id!,
      scope_type: "project",
      project_id: projectId,
      period: "day",
      range_from: "2026-03-08",
      range_to: "2026-03-08",
      status: status!,
      requested_at: `2026-03-09T00:00:0${index}.000Z`,
      completed_at: status === "completed" ? `2026-03-09T00:00:0${index}.500Z` : null,
    }),
  );
  const summaries = ["old", "new"].map((name, index) =>
    insert("report_summaries", {
      id: `legacy-${name}`,
      request_id: `r-${name}`,
      period: "day",
      range_from: "2026-03-08",
      range_to: "2026-03-08",
      project_id: projectId,
      title: "Synthetic",
      executive_summary: "A synthetic day.",
      generated_by_agent: "claude",
      prompt_version: "v",
      created_at: `2026-03-09T00:00:0${index}.500Z`,
      is_current: index,
    }),
  );
  return { requests, summaries };
}
