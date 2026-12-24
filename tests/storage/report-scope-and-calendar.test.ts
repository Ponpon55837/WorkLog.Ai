// Gate B rows that had no test (C4 list): B12 (restart in another zone), B14 (import work), B22 (calendar number forms),
// B23 (a summary's scope is its request's, and a replacement record's is its versions'), B24 (source list without zone
// rules), B25 (the upgrade is a function of the file; a 1.7 backup into its own upgraded database).
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ProjectDataExport } from "../../packages/core/src/index.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { copyOf17Database, export17 } from "../helpers/time-hash-fixture.js";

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
  const directory = mkdtempSync(join(tmpdir(), "wi-phase1-close-"));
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

/** `bundle` as 1.7 wrote it: no calendar, no records, one `is_current` flag per summary. */
function asLegacy(bundle: ProjectDataExport): ProjectDataExport {
  const copy = structuredClone(bundle);
  const tables = rowsOf(copy);
  tables.report_summary_replacements = [];
  for (const request of tables.report_synthesis_requests!) {
    delete request.calendar_json;
    delete request.calendar_key;
    delete request.time_zone;
  }
  for (const summary of tables.report_summaries!) {
    delete summary.calendar_key;
    summary.is_current = 1;
  }
  return copy;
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
    const source = tracked(root);
    const id = publish(source.store, source.projectId, "2026-03-08", "UTC");
    const path = join(here, "data.sqlite");
    const target = open(path);
    importThrough("bundle", target, asLegacy(source.store.exportProjectData({ type: "all" })));
    // An imported project starts paused.
    for (const project of target.listProjects()) target.updateProject(project.id, { status: "tracked" });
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

describe("importing many versions (B14)", () => {
  /** A file of `n` summaries over `n / 2` days in two zones, each its own request. */
  function file(root: string, n: number): ProjectDataExport {
    const source = tracked(root);
    vi.useFakeTimers({ toFake: ["Date"] });
    for (let index = 0; index < n; index += 1) {
      vi.setSystemTime(T0 + index);
      const day = new Date(Date.UTC(2020, 0, 1) + Math.floor(index / 2) * 86_400_000).toISOString().slice(0, 10);
      const request = source.store.createReportSynthesisRequest({
        period: "day",
        date: day,
        timeZone: index % 2 ? "Asia/Taipei" : "UTC",
        projectId: source.projectId,
      });
      if (request.outcome !== "report_synthesis_request") throw new Error(request.outcome);
      source.db
        .prepare("UPDATE report_synthesis_requests SET status = 'completed', completed_at = requested_at WHERE id = ?")
        .run(request.request.id);
      source.db
        .prepare(
          `INSERT INTO report_summaries (id, request_id, period, range_from, range_to, project_id, calendar_key, title,
             executive_summary, generated_by_agent, prompt_version, created_at)
           SELECT 's-' || r.id, r.id, r.period, r.range_from, r.range_to, r.project_id, r.calendar_key, 't', 's', 'a',
             'v', r.requested_at FROM report_synthesis_requests r WHERE r.id = ?`,
        )
        .run(request.request.id);
    }
    vi.useRealTimers();
    return source.store.exportProjectData({ type: "all" });
  }

  it.skipIf(!vmStepsAvailable())("runs VM steps in proportion to the rows, and no statement picks a winner", () => {
    const root = join(workspace(), "orchard");
    const steps = [100, 1_000].map((n) => {
      const bundle = file(root, n);
      const target = open();
      const probe = withReadProbe(handle(target), () => importThrough("bundle", target, bundle));
      expect(handle(target).prepare("SELECT count(*) AS n FROM report_summaries").get()).toEqual({ n });
      const statements = [...probe.totals.bySql.keys()].filter((sql) => /report_summar/.test(sql));
      expect(statements.length).toBeGreaterThan(0);
      for (const sql of statements) {
        expect(sql).not.toMatch(/is_current/);
        expect(sql, "no statement orders versions to pick one").not.toMatch(/ORDER BY [^)]*created_at DESC/i);
      }
      return probe.totals.vmSteps!;
    });
    // Ten times the rows: at most ten times the steps (the fixed part only lowers the ratio); 5% for B-tree depth.
    expect(steps[1]! / steps[0]!).toBeLessThanOrEqual(10.5);
  });
});

describe("a request's stored calendar (B22, B24)", () => {
  it("imports [1, 2], 1e3 and like number forms as the one stored text, and refuses dates more than a day off", () => {
    const root = join(workspace(), "orchard");
    const source = tracked(root);
    const id = publish(source.store, source.projectId, "2026-01-02", "Asia/Taipei");
    const bundle = source.store.exportProjectData({ type: "all" });
    const request = rowsOf(bundle).report_synthesis_requests![0]!;
    const stored = String(request.calendar_json);
    const instants = JSON.parse(stored) as number[];
    const forms = [
      `[ ${instants.join(" , ")} ]`,
      `[${instants.map((value) => `${value / 1000}e3`).join(",")}]`,
      `[${instants.map((value) => `${value}.0`).join(",\n")}]`,
    ];
    for (const path of IMPORT_PATHS)
      for (const form of forms) {
        const copy = structuredClone(bundle);
        rowsOf(copy).report_synthesis_requests![0]!.calendar_json = form;
        rowsOf(copy).report_synthesis_requests![0]!.calendar_key = "c1:not-the-key";
        const target = open();
        importThrough(path, target, copy);
        expect(
          handle(target).prepare("SELECT calendar_json, calendar_key FROM report_synthesis_requests").get(),
        ).toEqual({ calendar_json: stored, calendar_key: request.calendar_key });
        expect(handle(target).prepare("SELECT id, calendar_key FROM report_summaries").get()).toEqual({
          id,
          calendar_key: request.calendar_key,
        });
      }
    // Every instant moved alike keeps the days in step; the second is the start of the date itself.
    const DAY = 86_400_000;
    const offset = Date.UTC(2026, 0, 2) - instants[1]!;
    for (const [shift, accepted] of [
      [-DAY + offset, true],
      [DAY + offset, true],
      [-DAY + offset - 1000, false],
      [DAY + offset + 1000, false],
    ] as const)
      for (const path of IMPORT_PATHS) {
        const copy = structuredClone(bundle);
        rowsOf(copy).report_synthesis_requests![0]!.calendar_json = JSON.stringify(
          instants.map((value) => value + shift),
        );
        const target = open();
        const run = () => importThrough(path, target, copy);
        if (accepted) expect(run, String(shift)).not.toThrow();
        else expect(run, String(shift)).toThrow();
      }
  });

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
  const CHANGES = [
    ["range", { range_from: "2026-01-05", range_to: "2026-01-05" }],
    ["period", { period: "week" }],
    ["project", { project_id: null }],
  ] as const;
  it.each(IMPORT_PATHS.flatMap((path) => CHANGES.map(([name, change]) => [path, name, change] as const)))(
    "refuses a summary row whose scope differs from its request's, naming it (%s, %s)",
    (path, _name, change) => {
      const source = tracked(join(workspace(), "orchard"));
      const id = publish(source.store, source.projectId, "2026-01-02", "UTC");
      const bundle = structuredClone(source.store.exportProjectData({ type: "all" }));
      Object.assign(rowsOf(bundle).report_summaries![0]!, change);
      const target = open();
      let message = "";
      try {
        importThrough(path, target, bundle);
      } catch (error) {
        message = (error as Error).message;
      }
      const stored = handle(target)
        .prepare("SELECT period, range_from, range_to, project_id FROM report_summaries WHERE id = ?")
        .get(id);
      expect({ stored, message }).toMatchObject({ stored: undefined, message: expect.stringContaining(id) });
    },
  );

  /** A file with two versions of one day, so it holds one replacement record. */
  function replaced(): ProjectDataExport {
    const source = tracked(join(workspace(), "orchard"));
    vi.useFakeTimers({ toFake: ["Date"], now: T0 });
    publish(source.store, source.projectId, "2026-01-02", "UTC");
    vi.setSystemTime(T0 + 1);
    publish(source.store, source.projectId, "2026-01-02", "UTC");
    vi.useRealTimers();
    return structuredClone(source.store.exportProjectData({ type: "all" }));
  }

  it.each(IMPORT_PATHS.flatMap((path) => CHANGES.map(([name, change]) => [path, name, change] as const)))(
    "refuses a replacement record whose scope differs from its versions', naming it (%s, %s)",
    (path, _name, change) => {
      const bundle = replaced();
      const record = rowsOf(bundle).report_summary_replacements![0]!;
      Object.assign(record, change);
      const target = open();
      expect(() => importThrough(path, target, bundle)).toThrow(String(record.id));
      expect(dump(handle(target), ["projects", "report_summaries", "report_summary_replacements"])).toEqual({
        projects: [],
        report_summaries: [],
        report_summary_replacements: [],
      });
    },
  );

  it.each(IMPORT_PATHS)("keeps a record under the calendar key derived for its versions (%s)", (path) => {
    const bundle = replaced();
    const tables = rowsOf(bundle);
    const key = tables.report_synthesis_requests![0]!.calendar_key;
    for (const table of ["report_synthesis_requests", "report_summaries", "report_summary_replacements"])
      for (const row of tables[table]!) row.calendar_key = "c1:not-the-key";
    const target = open();
    importThrough(path, target, bundle);
    expect(handle(target).prepare("SELECT calendar_key FROM report_summary_replacements").all()).toEqual([
      { calendar_key: key },
    ]);
  });

  it.each(IMPORT_PATHS)("checks a summary against a request only this database holds (%s)", (path) => {
    const source = tracked(join(workspace(), "orchard"));
    publish(source.store, source.projectId, "2026-01-02", "UTC");
    const bundle = source.store.exportProjectData({ type: "all" });
    const target = open();
    importThrough(path, target, bundle);
    const later = structuredClone(bundle);
    rowsOf(later).report_synthesis_requests = [];
    Object.assign(rowsOf(later).report_summaries![0]!, { id: "another-version", period: "week" });
    expect(() => importThrough(path, target, later)).toThrow("another-version");
    rowsOf(later).report_summaries![0]!.period = "day";
    importThrough(path, target, later);
    expect(handle(target).prepare("SELECT count(*) AS n FROM report_summaries").get()).toEqual({ n: 2 });
  });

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
        .join("\n");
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
    const before = JSON.stringify(rowsOf(store.exportProjectData({ type: "all" })));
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
    expect(JSON.stringify(rowsOf(store.exportProjectData({ type: "all" })))).toBe(before);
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
