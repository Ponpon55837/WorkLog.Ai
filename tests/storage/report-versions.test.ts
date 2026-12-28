// Gate B rows of MF4 (report-summary version identity and head): B11, B12, B13, B17, B21, B26, B27.
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import {
  LEGACY_OPEN_REQUEST_REASON,
  REPORT_GROUP_COLUMNS,
  reportGroupUnreplaced,
  unreplaced,
  type ReportGroup,
  type ReportReplacement,
} from "../../packages/storage/src/report-versions.js";
import { useSequentialIds } from "../helpers/sequential-ids.js";
import { insertShared } from "../helpers/shared-request.js";

// Per-row VM steps at two sizes are exact integers only when both sizes read the newest rows alike (useSequentialIds).
useSequentialIds();

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const DAY = 86_400_000;
const T0 = Date.UTC(2026, 11, 1);

interface Machine {
  store: WorkIntelligenceStore;
  db: DatabaseSync;
  projectId: string;
}

function workspace(): string {
  const directory = mkdtempSync(join(tmpdir(), "work-intelligence-report-versions-"));
  directories.push(directory);
  return directory;
}

/** A store with one tracked project at `root` (machines that share `root` hold the same project). */
function machine(root: string): Machine {
  mkdirSync(root, { recursive: true });
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Report fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  return { store, db: (store as unknown as { db: DatabaseSync }).db, projectId: project.id };
}

function clock(at: number): void {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(at);
}

function createRequest(
  m: Machine,
  options: { date?: string; timeZone?: string; period?: "day" | "year"; global?: boolean; key?: string } = {},
): string {
  const created = m.store.createReportSynthesisRequest({
    period: options.period ?? "day",
    date: options.date ?? "2026-01-02",
    timeZone: options.timeZone ?? "UTC",
    ...(options.global ? {} : { projectId: m.projectId }),
    ...(options.key ? { idempotencyKey: options.key } : {}),
  });
  if (created.outcome !== "report_synthesis_request") throw new Error(`Expected a request, got ${created.outcome}.`);
  return created.request.id;
}

function save(m: Machine, requestId: string, title = "Version", sources: string[] = []) {
  return m.store.saveReportSummary({
    requestId,
    title,
    executiveSummary: "A fictional period.",
    highlights: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: sources,
    generatedByAgent: "claude",
    promptVersion: "report-synthesis-v2",
  });
}

/** One publish at `at`: a new request of the default group and its summary. Returns the summary's ID. */
function publish(m: Machine, at: number, options: Parameters<typeof createRequest>[1] = {}): string {
  clock(at);
  const saved = save(m, createRequest(m, options));
  if (saved.outcome !== "report_summary_saved") throw new Error(`Expected a saved summary, got ${saved.outcome}.`);
  return saved.summary.id;
}

function currentIds(m: Machine, filter: { date?: string; period?: "day" | "year" } = {}): string[] {
  const result = m.store.listReportSummaries({ period: filter.period ?? "day", date: filter.date ?? "2026-01-02" });
  if (result.outcome !== "report_summaries") throw new Error("Expected summaries.");
  return result.summaries.map((summary) => summary.id);
}

function current(m: Machine): string | undefined {
  const ids = currentIds(m);
  expect(ids.length).toBeLessThanOrEqual(1);
  return ids[0];
}

function remove(m: Machine, id: string): void {
  expect(m.store.deleteReportSummary(id)).toMatchObject({ outcome: "report_summary_deleted" });
}

function merge(into: Machine, from: Machine | ReturnType<WorkIntelligenceStore["exportProjectData"]>): void {
  const bundle = "store" in from ? from.store.exportProjectData({ type: "all" }) : from;
  const result = into.store.importProjectData({ bundle });
  expect(result.outcome).toBe("project_data_imported");
}

function records(m: Machine): string {
  return JSON.stringify(m.db.prepare("SELECT * FROM report_summary_replacements ORDER BY id").all());
}

/**
 * `n` versions of one group (a request of `date`), oldest first one millisecond apart, each replaced by the next
 * `width` versions, written directly in one transaction. Returns the IDs oldest first.
 */
function seedGroup(m: Machine, n: number, width: number, options: { date?: string; prefix?: string } = {}): string[] {
  clock(T0);
  const requestId = createRequest(m, options.date ? { date: options.date } : {});
  m.db.exec("BEGIN");
  const version = m.db.prepare(
    `INSERT INTO report_summaries (id, request_id, period, range_from, range_to, project_id, calendar_key, title,
       executive_summary, generated_by_agent, prompt_version, created_at)
     SELECT ?, r.id, r.period, r.range_from, r.range_to, r.project_id, r.calendar_key, 't', 's', 'a', 'v', ?
     FROM report_synthesis_requests r WHERE r.id = ?`,
  );
  const record = m.db.prepare(
    `INSERT INTO report_summary_replacements (id, replaced_id, replaced_by_id, project_id, period, range_from, range_to, calendar_key)
     SELECT json_array(?1, s.id), ?1, s.id, s.project_id, s.period, s.range_from, s.range_to, s.calendar_key
     FROM report_summaries s WHERE s.id = ?2`,
  );
  const ids = Array.from({ length: n }, (_, index) => `${options.prefix ?? "v"}${String(index).padStart(5, "0")}`);
  ids.forEach((id, index) => {
    version.run(id, new Date(T0 + index).toISOString(), requestId);
    for (let back = 1; back <= width && index - back >= 0; back += 1) record.run(ids[index - back]!, id);
  });
  m.db.exec("COMMIT");
  return ids;
}

// Gate B13 (head).
describe("the head function", () => {
  const chain = (ids: string[]): ReportReplacement[] =>
    ids.slice(1).map((id, index) => ({ replaced_id: ids[index]!, replaced_by_id: id }));
  const heads = (ids: readonly string[], records: readonly ReportReplacement[]) => unreplaced(ids, records).heads;

  it("follows head.mjs: cycles do not replace each other, missing IDs are passed through", () => {
    // Versions are given newest first (X at 30, Y at 20, Z at 10, P at 40).
    expect(
      heads(
        ["X", "Y"],
        [
          { replaced_id: "X", replaced_by_id: "Y" },
          { replaced_id: "Y", replaced_by_id: "X" },
        ],
      ),
    ).toEqual(["X", "Y"]);
    const cycle = [
      { replaced_id: "X", replaced_by_id: "Y" },
      { replaced_id: "Y", replaced_by_id: "X" },
    ];
    expect(heads(["X", "Y", "Z"], cycle)[0]).toBe("X");
    const withP = [...cycle, ...["X", "Y", "Z"].map((id) => ({ replaced_id: id, replaced_by_id: "P" }))];
    expect(heads(["P", "X", "Y", "Z"], withP)).toEqual(["P"]);
    // P deleted: its ID is passed through and the cycle is unreplaced again.
    expect(heads(["X", "Y", "Z"], withP)[0]).toBe("X");
    // A self record on the latest leaves it the latest.
    expect(heads(["L", "K"], [{ replaced_id: "L", replaced_by_id: "L" }])[0]).toBe("L");
    // A → gone → B: B replaces A through the missing ID.
    expect(
      heads(
        ["A", "B"],
        [
          { replaced_id: "A", replaced_by_id: "gone" },
          { replaced_id: "gone", replaced_by_id: "B" },
        ],
      ),
    ).toEqual(["B"]);
  });

  it("equals ORDER BY created_at DESC, id DESC over the unreplaced set, with text times and IDs outside the BMP", () => {
    const m = machine(join(workspace(), "p"));
    m.db.exec("CREATE TEMP TABLE v (id TEXT PRIMARY KEY, created_at TEXT NOT NULL)");
    const ids = ["a", "\u{1F600}", "￿", "\u{10000}b", "z"];
    let seed = 11;
    const rnd = (n: number) => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) >>> 8) % n;
    for (let round = 0; round < 300; round += 1) {
      m.db.exec("DELETE FROM temp.v");
      for (const id of ids) {
        m.db.prepare("INSERT INTO temp.v VALUES (?, ?)").run(id, `2026-01-0${1 + rnd(3)}T00:00:00.000Z`);
      }
      const recordSet = Array.from({ length: rnd(5) }, () => ({
        replaced_id: ids[rnd(ids.length)]!,
        replaced_by_id: ids[rnd(ids.length)]!,
      }));
      const ordered = (
        m.db.prepare("SELECT id FROM temp.v ORDER BY created_at DESC, id DESC").all() as Array<{
          id: string;
        }>
      ).map((row) => row.id);
      const free = heads(ordered, recordSet);
      const sqlHead = (
        m.db
          .prepare(
            `SELECT id FROM temp.v WHERE id IN (SELECT value FROM json_each(?)) ORDER BY created_at DESC, id DESC LIMIT 1`,
          )
          .get(JSON.stringify(free)) as { id: string } | undefined
      )?.id;
      expect(free[0]).toBe(sqlHead);
    }
  });

  // #678 round 2: `steps` is counted by the pass itself, so the equation below proves only the loops it counts. Work
  // that is not counted (a spread copy, a `for…of` lookup, `findLast`, a rescan) cannot be measured without timing, so
  // the body is pinned to the one whose closed form was derived: any edit, of any shape, fails here until its author
  // re-derives the step count (and the no-sort, no-linear-search reading) and records the new fingerprint.
  it("is the pass whose step count was derived: any edit to unreplaced must re-derive 2 x (nodes + edges)", () => {
    const source = readFileSync(new URL("../../packages/storage/src/report-versions.ts", import.meta.url), "utf8");
    const start = source.indexOf("export function unreplaced(");
    const body = source.slice(start, source.indexOf("\n}\n", start) + 2);
    // Comments, whitespace and trailing commas are formatting; everything else is the algorithm.
    const normalized = body
      .replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, "")
      .replace(/,(\s*[)\]}])/g, "$1")
      .replace(/\s+/g, " ")
      .trim();
    const fingerprint = createHash("sha256").update(normalized).digest("hex").slice(0, 16);
    expect(fingerprint, "unreplaced changed: re-derive its step count, then record this fingerprint").toBe(
      "eb316d2446b0fdd1",
    );
  });

  // #678: work, not milliseconds. The pass counts its own steps; 2 x (nodes + edges) at 2,500 and at 5,000 is linear,
  // where a walk per version would add a term that grows with the square and break the equation at both sizes.
  it("finds the head of 5,000 versions in exactly 2 x (nodes + edges) steps as a chain, a star, one cycle and dense-20", () => {
    const shapesOf = (n: number) => {
      const ids = Array.from({ length: n }, (_, index) => `v${String(n - 1 - index).padStart(5, "0")}`);
      const oldestFirst = [...ids].reverse();
      const shapes: Record<string, ReportReplacement[]> = {
        chain: chain(oldestFirst),
        star: oldestFirst.slice(0, -1).map((id) => ({ replaced_id: id, replaced_by_id: oldestFirst.at(-1)! })),
        cycle: [...chain(oldestFirst), { replaced_id: oldestFirst.at(-1)!, replaced_by_id: oldestFirst[0]! }],
        dense: oldestFirst.flatMap((id, index) =>
          oldestFirst.slice(index + 1, index + 21).map((later) => ({ replaced_id: id, replaced_by_id: later })),
        ),
        // Records through IDs that are not versions (deleted ones): they are nodes of the walk all the same.
        missing: oldestFirst.flatMap((id, index) => [
          { replaced_id: id, replaced_by_id: `gone${index}` },
          { replaced_id: `gone${index}`, replaced_by_id: oldestFirst[index + 1] ?? `gone${index}` },
        ]),
      };
      return { ids, shapes };
    };
    const nodes = (ids: readonly string[], records: readonly ReportReplacement[]) =>
      new Set([...ids, ...records.flatMap((record) => [record.replaced_id, record.replaced_by_id])]).size;
    for (const n of [2_500, 5_000]) {
      const { ids, shapes } = shapesOf(n);
      for (const [shape, records] of Object.entries(shapes)) {
        const { heads: found, steps } = unreplaced(ids, records);
        expect(found[0], `${shape} ${n}`).toBe(ids[0]);
        expect(steps, `${shape} ${n}`).toBe(2 * (nodes(ids, records) + records.length));
      }
    }
  });
});

// Gate B13 (records).
describe("report_summary_replacements", () => {
  it("has no foreign key, only its data-revision and deletion-record triggers, and no trigger writes to it", () => {
    const m = machine(join(workspace(), "p"));
    expect(m.db.prepare("SELECT * FROM pragma_foreign_key_list('report_summary_replacements')").all()).toEqual([]);
    const triggers = (
      m.db
        .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'report_summary_replacements'")
        .all() as Array<{ name: string }>
    ).map((row) => row.name);
    expect(triggers.sort()).toEqual([
      "trg_data_revision_report_summary_replacements_delete",
      "trg_data_revision_report_summary_replacements_insert",
      "trg_data_revision_report_summary_replacements_update",
      "trg_deleted_report_summary_replacements",
    ]);
    const writers = m.db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND sql LIKE '%report_summary_replacements%'")
      .all() as Array<{ name: string }>;
    expect(writers.map((row) => row.name).sort()).toEqual(triggers.sort());
    expect(
      m.db.prepare("SELECT name FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'report_summaries'").all(),
    ).toEqual(expect.not.arrayContaining([expect.objectContaining({ name: expect.stringContaining("bridge") })]));
  });

  it("stores a record's id as json_array of its ends, refusing NULL, another id and non-text ends", () => {
    const m = machine(join(workspace(), "p"));
    const insert = (id: unknown, a: unknown, b: unknown) =>
      m.db
        .prepare(
          `INSERT INTO report_summary_replacements (id, replaced_id, replaced_by_id, project_id, period, range_from, range_to)
           VALUES (?, ?, ?, NULL, 'day', '2026-01-02', '2026-01-02')`,
        )
        .run(id as never, a as never, b as never);
    expect(() => insert(null, "a", "b")).toThrow();
    expect(() => insert("a>b", "a", "b")).toThrow();
    expect(() => insert('["a",1]', "a", 1)).toThrow();
    expect(() => insert("x", null, "b")).toThrow();
    insert(JSON.stringify(["a", "b>c"]), "a", "b>c");
    insert(JSON.stringify(["a>b", "c"]), "a>b", "c");
    insert(JSON.stringify(['q"\\,', "\u{1F600}"]), 'q"\\,', "\u{1F600}");
    expect(() => insert(JSON.stringify(["a", "b>c"]), "a", "b>c")).toThrow();
    expect(m.db.prepare("SELECT COUNT(*) AS n FROM report_summary_replacements").get()).toEqual({ n: 3 });
  });
});

describe("publish, delete and import (B13, B17, B26)", () => {
  it("passes the edges.mjs cases through the real publish, delete and import", () => {
    const root = join(workspace(), "p");
    const fresh = () => machine(root);
    // Clock back, local: the later publish is current; every created_at is the clock's.
    {
      const a = fresh();
      const first = publish(a, T0 + 1000);
      const second = publish(a, T0);
      expect(current(a)).toBe(second);
      const b = fresh();
      merge(b, a);
      expect(current(b)).toBe(second);
      const times = b.db.prepare("SELECT id, created_at FROM report_summaries ORDER BY id").all();
      expect(times).toEqual(
        [
          { id: first, created_at: new Date(T0 + 1000).toISOString() },
          { id: second, created_at: new Date(T0).toISOString() },
        ].sort((left, right) => (left.id < right.id ? -1 : 1)),
      );
    }
    // Same millisecond, two publishes.
    {
      const a = fresh();
      publish(a, T0);
      const later = publish(a, T0);
      expect(current(a)).toBe(later);
    }
    // M3-1: one a year ahead, 5 on B, 1 on A; both import orders.
    {
      const a = fresh();
      publish(a, T0 + 365 * DAY);
      const b = fresh();
      merge(b, a);
      let lastB = "";
      for (let i = 1; i <= 5; i += 1) lastB = publish(b, T0 + i * DAY);
      const a2 = publish(a, T0 + 90 * DAY);
      const x = fresh();
      merge(x, a);
      merge(x, b);
      const y = fresh();
      merge(y, b);
      merge(y, a);
      expect(current(x)).toBe(current(y));
      expect([a2, lastB]).toContain(current(x));
    }
    // Skewed row repaired by the next local publish; a publish after a merge wins on both sides.
    {
      const a = fresh();
      publish(a, T0 + 365 * DAY);
      const fix = publish(a, T0 + DAY);
      expect(current(a)).toBe(fix);
      const b = fresh();
      publish(b, T0);
      merge(b, a);
      const after = publish(b, T0 + 2);
      merge(a, b);
      expect(current(a)).toBe(after);
      expect(current(b)).toBe(after);
    }
    // D1: a1, a2, delete a2; B holds one 310 days older; both orders.
    {
      const a = fresh();
      const a1 = publish(a, T0 + 10 * DAY);
      remove(a, publish(a, T0 + 11 * DAY));
      const b = fresh();
      publish(b, T0 - 300 * DAY);
      const x = fresh();
      merge(x, b);
      merge(x, a);
      const y = fresh();
      merge(y, a);
      merge(y, b);
      expect(current(x)).toBe(a1);
      expect(current(y)).toBe(a1);
    }
    // D2: v1 a year ahead, v2, v3; delete v3 → v2; D2b: delete the middle → v3.
    {
      const a = fresh();
      publish(a, T0 + 365 * DAY);
      const v2 = publish(a, T0 + DAY);
      remove(a, publish(a, T0 + 2 * DAY));
      expect(current(a)).toBe(v2);
      const b = fresh();
      publish(b, T0 + 365 * DAY);
      const w2 = publish(b, T0 + DAY);
      const w3 = publish(b, T0 + 2 * DAY);
      remove(b, w2);
      expect(current(b)).toBe(w3);
    }
    // D3: delete v2, import the machine's own older file: v2 stays deleted.
    {
      const a = fresh();
      const v1 = publish(a, T0);
      const v2 = publish(a, T0 + DAY);
      const backup = a.store.exportProjectData({ type: "all" });
      remove(a, v2);
      merge(a, backup);
      expect(current(a)).toBe(v1);
    }
  });

  // Gate B26 (any version can be deleted).
  it("deletes any version: chain p1 (a year ahead) to p5 gives p5, p5, p4, p2, then an empty group", () => {
    const m = machine(join(workspace(), "p"));
    const p = [publish(m, T0 + 365 * DAY), ...[2, 3, 4, 5].map((i) => publish(m, Date.UTC(2026, 11, i)))];
    const before = records(m);
    expect(current(m)).toBe(p[4]);
    remove(m, p[2]!);
    expect(current(m)).toBe(p[4]);
    remove(m, p[4]!);
    expect(current(m)).toBe(p[3]);
    remove(m, p[3]!);
    expect(current(m)).toBe(p[1]);
    // Records are never rewritten by a delete.
    expect(records(m)).toBe(before);
    remove(m, p[1]!);
    remove(m, p[0]!);
    expect(currentIds(m)).toEqual([]);
  });

  // Gate B13 and B26 (cross-group records).
  it("keeps cross-group records byte-equal through deletes (RT's cases)", () => {
    const m = machine(join(workspace(), "p"));
    const g = (id: string) => [m.projectId, "day", "2026-01-02", "2026-01-02", null, id] as const;
    const insertVersion = m.db.prepare(
      `INSERT INTO report_summaries (id, request_id, period, range_from, range_to, project_id, calendar_key, title,
         executive_summary, generated_by_agent, prompt_version, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 't', 's', 'a', 'v', ?)`,
    );
    clock(T0);
    const requestId = createRequest(m);
    for (const [id, day] of [
      ["A", "2026-01-02"],
      ["X", "2026-01-03"],
      ["B", "2026-01-02"],
    ] as const) {
      insertVersion.run(
        id,
        requestId,
        "day",
        day,
        day,
        m.projectId,
        null,
        `2026-12-0${id === "A" ? 1 : id === "X" ? 2 : 3}T00:00:00.000Z`,
      );
    }
    const record = m.db.prepare(
      `INSERT INTO report_summary_replacements (id, replaced_id, replaced_by_id, project_id, period, range_from, range_to, calendar_key)
       VALUES (json_array(?1, ?2), ?1, ?2, ?3, 'day', ?4, ?4, NULL)`,
    );
    record.run("A", "X", m.projectId, "2026-01-02");
    record.run("X", "B", m.projectId, "2026-01-02");
    expect(currentIds(m)).toEqual(["B"]);
    const before = records(m);
    remove(m, "X");
    expect(records(m)).toBe(before);
    expect(currentIds(m)).toEqual(["B"]);
    void g;
  });

  // #678, the SQL half of a head read: two statements, each bounded by its group index, returning exactly the group's
  // versions and records. A larger group of the same project sits beside
  // them, so a read that walks the project (or the table) and filters shows in the plan and, on Node 26.8+, the VM steps.
  it("reads a group's head with two index-bounded statements whose rows are exactly its versions and records", () => {
    const m = machine(join(workspace(), "p"));
    const groups = [
      { ids: seedGroup(m, 2_500, 20, { date: "2026-01-03", prefix: "h" }), records: 20 * 2_500 - 210 },
      { ids: seedGroup(m, 5_000, 20, { date: "2026-01-02", prefix: "f" }), records: 20 * 5_000 - 210 },
    ];
    seedGroup(m, 20_000, 1, { date: "2026-01-04", prefix: "u" });
    const groupOf = (id: string): ReportGroup =>
      m.db.prepare(`SELECT ${REPORT_GROUP_COLUMNS.join(", ")} FROM report_summaries WHERE id = ?`).get(id) as never;
    expect(m.db.prepare("SELECT name FROM sqlite_master WHERE name = 'sqlite_stat1'").all()).toEqual([]);
    const work = new Map<string, Array<{ rows: number; steps: number }>>();
    for (const { ids, records } of groups) {
      const label = String(ids.length);
      const group = groupOf(ids[0]!);
      const { value, totals } = withReadProbe(m.db, () => reportGroupUnreplaced(m.db, group));
      expect(value[0], label).toBe(ids.at(-1));
      expect(totals.executions, label).toBe(2);
      expect(totals.rows, label).toBe(ids.length + records);
      expect(totals.sortedRows, label).toBe(0);
      expect(totals.unbounded, label).toEqual([]);
      for (const sql of totals.bySql.keys()) {
        const plan = (m.db.prepare(`EXPLAIN QUERY PLAN ${sql}`).all() as Array<{ detail: string }>).map(
          (row) => row.detail,
        );
        // Every group column is a key of the seek: no shorter prefix (the project index) and no sort.
        expect(plan, `${label}: ${sql}`).toEqual([
          expect.stringMatching(
            /^SEARCH [sx] USING (?:COVERING )?INDEX idx_report_(?:summaries|summary_replacements)_group \(project_id=\? AND period=\? AND range_from=\? AND range_to=\? AND calendar_key=\?\)$/,
          ),
        ]);
      }
      for (const [sql, statement] of totals.bySql) {
        if (statement.vmSteps === undefined) continue;
        work.set(sql, [...(work.get(sql) ?? []), { rows: statement.rows, steps: statement.vmSteps }]);
      }
    }
    // VM steps (Node 26.8+) are deterministic and, per statement, the same steps per returned row at both sizes plus a
    // fixed setup (measured: 4 per version + 13, 6 per record + 13). Rows a statement walks without returning them
    // (the other groups) show as a setup that is no longer small.
    if (vmStepsAvailable()) {
      expect(work.size).toBe(2);
      for (const [sql, [half, full]] of work) {
        const perRow = (full!.steps - half!.steps) / (full!.rows - half!.rows);
        const setup = half!.steps - perRow * half!.rows;
        expect({ integer: Number.isInteger(perRow), small: setup >= 0 && setup <= 50 }, sql).toEqual({
          integer: true,
          small: true,
        });
      }
    }
  });

  // Bounded by work, not wall clock: each delete is one keyed row change, nothing scans or rewrites the records.
  // Gate B13 (5,000-chain and dense-20 delete cost).
  it("deletes a 5,000 chain oldest first and a dense-20 of 2,000 in random order with keyed work per row", () => {
    for (const [shape, n] of [
      ["chain", 5_000],
      ["dense", 2_000],
    ] as const) {
      const m = machine(join(workspace(), shape));
      const ids = seedGroup(m, n, shape === "chain" ? 1 : 20);
      const count = m.db.prepare("SELECT COUNT(*) AS n FROM report_summary_replacements").get();
      let seed = 3;
      const order =
        shape === "chain"
          ? [...ids]
          : [...ids]
              .map((id) => ({ id, rank: (seed = (seed * 48271) % 2147483647) }))
              .sort((left, right) => left.rank - right.rank)
              .map((entry) => entry.id);
      const plan = m.db.prepare("EXPLAIN QUERY PLAN DELETE FROM report_summaries WHERE id = ?").all("v00000") as {
        detail: string;
      }[];
      expect(plan.map((row) => row.detail).join("; "), shape).toMatch(/^SEARCH report_summaries USING /);
      const triggers = m.db
        .prepare("SELECT name, sql FROM sqlite_master WHERE type = 'trigger' AND tbl_name = 'report_summaries'")
        .all() as { name: string; sql: string }[];
      expect(triggers.filter((row) => row.sql.includes("report_summary_replacements"))).toEqual([]);
      const children = (
        m.db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]
      ).flatMap(({ name }) =>
        (
          m.db.prepare('SELECT "from" AS column, "table" AS parent FROM pragma_foreign_key_list(?)').all(name) as {
            column: string;
            parent: string;
          }[]
        )
          .filter((key) => key.parent === "report_summaries")
          .map((key) => ({ name, column: key.column })),
      );
      for (const child of children) {
        const indexed = (
          m.db.prepare("SELECT name FROM pragma_index_list(?)").all(child.name) as { name: string }[]
        ).some(
          (index) =>
            (
              m.db.prepare("SELECT name FROM pragma_index_info(?) WHERE seqno = 0").get(index.name) as
                { name: string } | undefined
            )?.name === child.column,
        );
        expect(indexed, `${child.name}.${child.column}`).toBe(true);
      }
      const remaining = new Set(ids);
      for (const [step, id] of order.entries()) {
        m.db.prepare("DELETE FROM report_summaries WHERE id = ?").run(id);
        remaining.delete(id);
        if (step % 250 === 249 && remaining.size > 0) {
          expect(current(m)).toBe([...remaining].at(-1));
        }
      }
      expect(m.db.prepare("SELECT COUNT(*) AS n FROM report_summary_replacements").get()).toEqual(count);
    }
  });

  it("publishes once per request: a resend is a duplicate, and after its version is deleted it says so (B17)", () => {
    const m = machine(join(workspace(), "p"));
    clock(T0);
    const r1 = createRequest(m);
    const first = save(m, r1);
    if (first.outcome !== "report_summary_saved") throw new Error("Expected a saved summary.");
    clock(T0 + 1000);
    const r2 = createRequest(m);
    const second = save(m, r2);
    if (second.outcome !== "report_summary_saved") throw new Error("Expected a saved summary.");
    const again = save(m, r1);
    expect(again).toMatchObject({
      outcome: "report_summary_saved",
      duplicate: true,
      summary: { id: first.summary.id },
    });
    expect(m.db.prepare("SELECT COUNT(*) AS n FROM report_summaries").get()).toEqual({ n: 2 });
    expect(current(m)).toBe(second.summary.id);
    remove(m, first.summary.id);
    expect(save(m, r1)).toMatchObject({ outcome: "report_summary_request_not_ready", status: "completed" });
    expect(m.db.prepare("SELECT COUNT(*) AS n FROM report_summaries").get()).toEqual({ n: 1 });
    expect(m.store.getReportSynthesisRequest(r2)).toMatchObject({
      summary: { id: second.summary.id, isCurrent: true },
      summaryCount: 1,
    });
  });

  // Gate B13 (merge).
  it("merges two machines that completed one request: one current, detail with count 2, resend publishes nothing", () => {
    const root = join(workspace(), "p");
    const a = machine(root);
    clock(T0);
    const requestId = createRequest(a, { key: "shared" });
    const b = machine(root);
    merge(b, a);
    // Held by both machines, as by an earlier import: an import does not carry open requests.
    const held = a.db.prepare("SELECT * FROM report_synthesis_requests").all() as object[];
    insertShared(b.db, "report_synthesis_requests", held, { project_id: b.projectId });
    const ra = save(a, requestId, "On A");
    clock(T0 + 1000);
    const rb = save(b, requestId, "On B");
    if (ra.outcome !== "report_summary_saved" || rb.outcome !== "report_summary_saved")
      throw new Error("Expected saves.");
    for (const [into, from] of [
      [a, b],
      [b, a],
    ] as const) {
      merge(into, from);
      expect(current(into)).toBe(rb.summary.id);
      expect(into.store.getReportSynthesisRequest(requestId)).toMatchObject({
        request: { status: "completed" },
        summary: { id: rb.summary.id },
        summaryCount: 2,
      });
      expect(save(into, requestId)).toMatchObject({ duplicate: true });
    }
  });

  // Gate B12 and B13 (format-1 file conversion).
  it("reads a 1.7 file: is_current becomes records, a calendar-less request is legacy, open ones are failed", () => {
    const root = join(workspace(), "p");
    const a = machine(root);
    const older = publish(a, T0);
    const newer = publish(a, T0 + 1000);
    clock(T0 + 2000);
    const open = createRequest(a, { date: "2026-01-03" });
    const bundle = a.store.exportProjectData({ type: "all" });
    const tables = bundle.tables as unknown as Record<string, Array<Record<string, unknown>>>;
    tables.report_summary_replacements = [];
    for (const request of tables.report_synthesis_requests!) {
      delete request.calendar_json;
      delete request.calendar_key;
      delete request.time_zone;
    }
    for (const summary of tables.report_summaries!) {
      delete summary.calendar_key;
      summary.is_current = summary.id === older ? 1 : 0;
    }
    const b = machine(root);
    merge(b, bundle);
    expect(current(b)).toBe(older);
    expect(JSON.parse(records(b))).toEqual([
      expect.objectContaining({ id: JSON.stringify([newer, older]), replaced_id: newer, replaced_by_id: older }),
    ]);
    expect(b.store.getReportSynthesisRequest(open)).toMatchObject({
      request: { status: "failed", failureReason: LEGACY_OPEN_REQUEST_REASON },
    });
    expect(
      b.db.prepare("SELECT COUNT(*) AS n FROM report_synthesis_requests WHERE calendar_key IS NOT NULL").get(),
    ).toEqual({ n: 0 });
    // A file carries the records of the groups its versions are in, and only those.
    const c = machine(root);
    merge(c, a);
    expect(records(c)).toBe(records(a).replaceAll(a.projectId, c.projectId));
  });

  // Gate B13 (stated limit of the format-1 conversion).
  it("imports a 1.7 file again after its legacy-open request was retried, keeping the retried row without a conflict", () => {
    const root = join(workspace(), "p");
    const a = machine(root);
    clock(T0);
    const open = createRequest(a, { key: "legacy-open" });
    const bundle = a.store.exportProjectData({ type: "all" });
    const tables = bundle.tables as unknown as Record<string, Array<Record<string, unknown>>>;
    tables.report_summary_replacements = [];
    for (const request of tables.report_synthesis_requests!) {
      delete request.calendar_json;
      delete request.calendar_key;
      delete request.time_zone;
    }
    const b = machine(root);
    merge(b, bundle);
    expect(b.store.getReportSynthesisRequest(open)).toMatchObject({ request: { status: "failed" } });
    clock(T0 + 1000);
    expect(b.store.retryReportSynthesisRequest(open, { timeZone: "UTC" })).toMatchObject({ duplicate: false });
    const before = JSON.stringify(b.db.prepare("SELECT * FROM report_synthesis_requests WHERE id = ?").get(open));
    const again = b.store.importProjectData({ bundle });
    expect(again.outcome).toBe("project_data_imported");
    if (again.outcome !== "project_data_imported") throw new Error("Expected an import.");
    expect(again.conflicts.report_synthesis_requests).toBe(0);
    expect(b.store.getReportSynthesisRequest(open)).toMatchObject({ request: { status: "cancelled" } });
    expect(JSON.stringify(b.db.prepare("SELECT * FROM report_synthesis_requests WHERE id = ?").get(open))).toBe(before);
  });

  // Gate B13 (import).
  it("publishes D over every current head after a two-way merge, and reads the same head in both after D is deleted (external review)", () => {
    const root = join(workspace(), "p");
    const one = machine(root);
    // Other groups that must not move: one global group and one other project group.
    const global = publish(one, T0 - 2000, { global: true });
    const otherDay = publish(one, T0 - 1000, { date: "2026-01-09" });
    const a = publish(one, T0);
    const two = machine(root);
    merge(two, one);
    const b = publish(one, T0 + 1000);
    const c = publish(two, T0 + 2000);
    const fileB = one.store.exportProjectData({ type: "all" });
    const fileC = two.store.exportProjectData({ type: "all" });
    merge(two, fileB);
    merge(one, fileC);
    const others = (m: Machine) => ({
      global: m.store.listReportSummaries({ period: "day", date: "2026-01-02", scopeType: "all" }),
      day: currentIds(m, { date: "2026-01-09" }),
      records: m.db
        .prepare("SELECT * FROM report_summary_replacements WHERE replaced_id IN (?, ?) OR replaced_by_id IN (?, ?)")
        .all(global, otherDay, global, otherDay),
    });
    const head = (m: Machine) => {
      const listed = m.store.listReportSummaries({ period: "day", date: "2026-01-02", projectId: m.projectId });
      if (listed.outcome !== "report_summaries") throw new Error("Expected summaries.");
      expect(listed.summaries).toHaveLength(1);
      return listed.summaries[0]!.id;
    };
    const free = (m: Machine) =>
      reportGroupUnreplaced(m.db, {
        project_id: m.projectId,
        period: "day",
        range_from: "2026-01-02",
        range_to: "2026-01-02",
        calendar_key: (
          m.db.prepare("SELECT calendar_key FROM report_summaries WHERE id = ?").get(a) as {
            calendar_key: string;
          }
        ).calendar_key,
      });
    const othersBefore = [others(one), others(two)];
    expect(othersBefore[0]!.day).toEqual([otherDay]);
    expect(othersBefore[0]!.global).toMatchObject({ summaries: [{ id: global }] });
    const ids = (m: Machine) =>
      (
        m.db
          .prepare("SELECT id FROM report_summaries WHERE range_from = '2026-01-02' AND project_id IS ? ORDER BY id")
          .all(m.projectId) as Array<{ id: string }>
      ).map((row) => row.id);
    for (const m of [one, two]) {
      expect(ids(m)).toEqual([a, b, c].sort());
      expect(free(m)).toEqual([c, b]);
      const all = m.store.listReportSummaries({
        period: "day",
        date: "2026-01-02",
        projectId: m.projectId,
        currentOnly: false,
      });
      if (all.outcome !== "report_summaries") throw new Error("Expected summaries.");
      expect(all.summaries.filter((summary) => summary.isCurrent).map((summary) => summary.id)).toEqual([c]);
      expect(head(m)).toBe(c);
    }
    // Records by structure: A, B and C by name, any other ID (the D of that database) as "D".
    const shape = (m: Machine) => {
      const name = new Map([
        [a, "A"],
        [b, "B"],
        [c, "C"],
      ]);
      return (
        m.db
          .prepare(
            "SELECT replaced_id, replaced_by_id FROM report_summary_replacements WHERE range_from = '2026-01-02' AND project_id IS ?",
          )
          .all(m.projectId) as Array<{ replaced_id: string; replaced_by_id: string }>
      )
        .map((row) => `${name.get(row.replaced_id) ?? "D"}>${name.get(row.replaced_by_id) ?? "D"}`)
        .sort();
    };
    expect(shape(one)).toEqual(["A>B", "A>C"]);
    expect(shape(two)).toEqual(["A>B", "A>C"]);
    const d1 = publish(one, T0 + 3000);
    const d2 = publish(two, T0 + 3001);
    expect(head(one)).toBe(d1);
    expect(head(two)).toBe(d2);
    expect(shape(one)).toEqual(["A>B", "A>C", "B>D", "C>D"]);
    expect(shape(two)).toEqual(shape(one));
    remove(one, d1);
    remove(two, d2);
    // The records through the deleted D name no existing version, so B and C are unreplaced again; the head is the
    // later of them by (created_at, id): C.
    expect(head(one)).toBe(c);
    expect(head(two)).toBe(c);
    expect(free(one)).toEqual([c, b]);
    expect(free(two)).toEqual([c, b]);
    expect(shape(one)).toEqual(["A>B", "A>C", "B>D", "C>D"]);
    expect(shape(two)).toEqual(shape(one));
    expect([others(one), others(two)]).toEqual(othersBefore);
  });

  // Gate B13 (seeded random histories).
  it("keeps a version current only while no later publish that saw it exists (seeded random histories)", () => {
    const root = join(workspace(), "p");
    let seed = 20_261_203;
    const rnd = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648;
    for (let history = 0; history < 12; history += 1) {
      const dbs = [machine(root), machine(root)];
      const seen = new Map<string, Set<string>>();
      const exports: Array<ReturnType<WorkIntelligenceStore["exportProjectData"]>> = [];
      for (let step = 0; step < 14; step += 1) {
        const index = Math.floor(rnd() * dbs.length);
        const m = dbs[index]!;
        const choice = rnd();
        if (choice < 0.45) {
          const present = (m.db.prepare("SELECT id FROM report_summaries").all() as Array<{ id: string }>).map(
            (row) => row.id,
          );
          const ancestors = new Set<string>();
          for (const id of present) {
            ancestors.add(id);
            for (const earlier of seen.get(id) ?? []) ancestors.add(earlier);
          }
          const id = publish(m, T0 + Math.floor((rnd() - 0.3) * 400) * DAY);
          seen.set(id, ancestors);
        } else if (choice < 0.6) {
          const present = m.db.prepare("SELECT id FROM report_summaries ORDER BY id").all() as Array<{ id: string }>;
          if (present.length > 0) remove(m, present[Math.floor(rnd() * present.length)]!.id);
        } else if (choice < 0.8) {
          merge(m, dbs[1 - index]!);
        } else if (choice < 0.9) {
          exports.push(m.store.exportProjectData({ type: "all" }));
        } else if (exports.length > 0) {
          merge(m, exports[Math.floor(rnd() * exports.length)]!);
        }
        for (const each of dbs) {
          const head = current(each);
          if (head === undefined) continue;
          const present = (each.db.prepare("SELECT id FROM report_summaries").all() as Array<{ id: string }>).map(
            (row) => row.id,
          );
          expect(present.some((id) => seen.get(id)?.has(head))).toBe(false);
        }
      }
    }
  }, 60_000);
});

describe("groups and calendars (B11, B12, B21, B27)", () => {
  // Gate B11.
  it("merges zone aliases and keeps apart zones whose calendars differ", () => {
    const m = machine(join(workspace(), "p"));
    const taipei = publish(m, T0, { timeZone: "asia/taipei" });
    const taipeiAgain = publish(m, T0 + 1, { timeZone: "Asia/Taipei" });
    const kolkata = publish(m, T0 + 2, { timeZone: "Asia/Kolkata" });
    const calcutta = publish(m, T0 + 3, { timeZone: "Asia/Calcutta" });
    expect(currentIds(m).sort()).toEqual([taipeiAgain, calcutta].sort());
    expect(currentIds(m)).not.toContain(taipei);
    expect(currentIds(m)).not.toContain(kolkata);
    const denver = publish(m, T0 + 4, { timeZone: "America/Denver", period: "year", date: "2026-03-01" });
    const phoenix = publish(m, T0 + 5, { timeZone: "America/Phoenix", period: "year", date: "2026-03-01" });
    expect(currentIds(m, { period: "year", date: "2026-03-01" }).sort()).toEqual([denver, phoenix].sort());
    const denverDay = publish(m, T0 + 6, { timeZone: "America/Denver", date: "2026-11-02" });
    const phoenixDay = publish(m, T0 + 7, { timeZone: "America/Phoenix", date: "2026-11-02" });
    expect(currentIds(m, { date: "2026-11-02" }).sort()).toEqual([denverDay, phoenixDay].sort());
  });

  // Gate B24 (zone functions throw: context read and publish of a stored request succeed) and the B12 rule that no read calls a host-zone function.
  it("reads a request's stored calendar: no zone rule is consulted after it was created", () => {
    const m = machine(join(workspace(), "p"));
    clock(T0);
    const requestId = createRequest(m, { timeZone: "Asia/Taipei" });
    const spy = vi.spyOn(Intl, "DateTimeFormat").mockImplementation(() => {
      throw new Error("zone rules were read");
    });
    try {
      expect(m.store.getReportSynthesisContext({ requestId }).outcome).toBe("report_context");
      expect(save(m, requestId).outcome).toBe("report_summary_saved");
      expect(currentIds(m)).toHaveLength(1);
    } finally {
      spy.mockRestore();
    }
  });

  it("compares a reused idempotency key with what the input states (B21)", () => {
    const m = machine(join(workspace(), "p"));
    clock(T0);
    const first = createRequest(m, { key: "k", timeZone: "Asia/Taipei" });
    const again = (input: Record<string, unknown>) =>
      m.store.createReportSynthesisRequest({ period: "day", idempotencyKey: "k", ...input } as never);
    expect(again({ date: "2026-01-02", timeZone: "Asia/Taipei", projectId: m.projectId })).toMatchObject({
      duplicate: true,
      request: { id: first },
    });
    expect(again({ projectId: m.projectId })).toMatchObject({ duplicate: true });
    expect(again({ date: "2026-01-03", projectId: m.projectId }).outcome).toBe("idempotency_conflict");
    expect(again({ date: "2026-01-02", timeZone: "UTC", projectId: m.projectId }).outcome).toBe("idempotency_conflict");
    expect(again({ date: "2026-01-02", timeZone: "Asia/Taipei" }).outcome).toBe("idempotency_conflict");
    expect(
      m.store.createReportSynthesisRequest({
        period: "week",
        date: "2026-01-02",
        idempotencyKey: "k",
        projectId: m.projectId,
      }).outcome,
    ).toBe("idempotency_conflict");
  });

  it("refuses an open request without a calendar at the database (B12)", () => {
    const m = machine(join(workspace(), "p"));
    expect(() =>
      m.db
        .prepare(
          `INSERT INTO report_synthesis_requests (id, idempotency_key, scope_type, period, range_from, range_to, status,
             requested_at, source_session_ids_json)
           VALUES ('r', 'r', 'all', 'day', '2026-01-02', '2026-01-02', 'pending', '2026-01-02T00:00:00.000Z', '[]')`,
        )
        .run(),
    ).toThrow();
  });

  it("shows the Denver pending request in attention beside a Phoenix completed one of the same dates (B27)", () => {
    const m = machine(join(workspace(), "p"));
    clock(T0);
    const denver = createRequest(m, { timeZone: "America/Denver", period: "year", date: "2026-03-01" });
    clock(T0 + 1000);
    publish(m, T0 + 1000, { timeZone: "America/Phoenix", period: "year", date: "2026-03-01" });
    const ids = JSON.stringify(m.store.getAttention());
    expect(ids).toContain(denver);
  });

  it("names no other spelling of the group: every SQL group filter goes through REPORT_GROUP_COLUMNS", () => {
    const files = ["report-synthesis-service.ts", "attention-service.ts", "project-data-export.ts"].map((name) =>
      readFileSync(new URL(`../../packages/storage/src/${name}`, import.meta.url), "utf8"),
    );
    for (const source of files) {
      expect(source).not.toMatch(/PARTITION BY[^)]*range_from[^)]*range_to/);
      expect(source).not.toMatch(/GROUP BY[^)]*range_from[^)]*range_to/);
    }
  });
});

function state(m: Machine, timeZone: string, options: { date?: string; global?: boolean } = {}) {
  const result = m.store.getReportSynthesisState({
    period: "day",
    date: options.date ?? "2026-01-02",
    timeZone,
    ...(options.global ? {} : { projectId: m.projectId }),
  });
  if (result.outcome !== "report_synthesis_state") throw new Error(`Expected a state, got ${result.outcome}.`);
  return result;
}

describe("the report synthesis state: the viewer's group by its calendar (B15, B22)", () => {
  it("gives a viewer the head of its group when two zone labels name one calendar (Berlin/Paris, Taipei/Shanghai, Tokyo/Seoul)", () => {
    for (const [first, second] of [
      ["Europe/Berlin", "Europe/Paris"],
      ["Asia/Taipei", "Asia/Shanghai"],
      ["Asia/Tokyo", "Asia/Seoul"],
    ] as const) {
      const m = machine(join(workspace(), "p"));
      const old = publish(m, T0, { timeZone: first });
      const replacing = publish(m, T0 + 1000, { timeZone: second });
      for (const viewer of [first, second]) {
        const read = state(m, viewer);
        expect(read.summary).toMatchObject({ id: replacing, isCurrent: true, timeZone: second });
        expect(read.summary?.calendarKey).toBe(read.calendarKey);
        expect(read.otherSummaries).toEqual([]);
      }
      expect(currentIds(m)).toEqual([replacing]);
      expect(currentIds(m)).not.toContain(old);
    }
  });

  it("reads a head older than 20 later versions of the same dates in other groups", () => {
    const m = machine(join(workspace(), "p"));
    const utc = publish(m, T0, { timeZone: "UTC" });
    for (let index = 1; index <= 21; index += 1) publish(m, T0 + index * 1000, { timeZone: "Asia/Taipei" });
    const all = m.store.listReportSummaries({ period: "day", date: "2026-01-02", currentOnly: false });
    if (all.outcome !== "report_summaries") throw new Error("Expected summaries.");
    expect(all.summaries.map((summary) => summary.id)).not.toContain(utc);
    expect(state(m, "UTC").summary?.id).toBe(utc);
    expect(state(m, "Asia/Taipei").otherSummaries.map((summary) => summary.id)).toEqual([utc]);
  });

  it("gives the viewer's group's open request, else its latest, and never another group's (B15)", () => {
    const m = machine(join(workspace(), "p"));
    clock(T0);
    const utcPending = createRequest(m, { timeZone: "UTC" });
    for (let index = 1; index <= 21; index += 1) {
      clock(T0 + index * 1000);
      createRequest(m, { timeZone: "Asia/Taipei" });
    }
    expect(state(m, "UTC").request).toMatchObject({ id: utcPending, status: "pending" });
    const pendingOnlyElsewhere = machine(join(workspace(), "q"));
    clock(T0);
    createRequest(pendingOnlyElsewhere, { timeZone: "Asia/Taipei" });
    expect(state(pendingOnlyElsewhere, "UTC").request).toBeUndefined();
    clock(T0 + 50_000);
    const later = createRequest(m, { timeZone: "UTC" });
    expect(save(m, later).outcome).toBe("report_summary_saved");
    expect(state(m, "UTC").request).toMatchObject({ id: utcPending, status: "pending" });
  });

  it("does not take a version for the viewer's because of its zone label: the key decides, nothing is rewritten (B22)", () => {
    const m = machine(join(workspace(), "p"));
    const taipei = publish(m, T0, { timeZone: "Asia/Taipei" });
    m.db.prepare("UPDATE report_summaries SET calendar_key = 'c1:another' WHERE id = ?").run(taipei);
    const before = JSON.stringify(m.db.prepare("SELECT * FROM report_summaries").all());
    const read = state(m, "Asia/Taipei");
    expect(read.summary).toBeUndefined();
    expect(read.otherSummaries).toMatchObject([{ id: taipei, timeZone: "Asia/Taipei", calendarKey: "c1:another" }]);
    expect(JSON.stringify(m.db.prepare("SELECT * FROM report_summaries").all())).toBe(before);
  });

  it("stands in the not-recorded group's head and request when the viewer's group has none", () => {
    const m = machine(join(workspace(), "p"));
    const legacy = publish(m, T0, { timeZone: "UTC" });
    m.db.exec("PRAGMA ignore_check_constraints = 1");
    m.db
      .prepare("UPDATE report_synthesis_requests SET time_zone = NULL, calendar_json = NULL, calendar_key = NULL")
      .run();
    m.db.prepare("UPDATE report_summaries SET calendar_key = NULL").run();
    m.db.exec("PRAGMA ignore_check_constraints = 0");
    expect(state(m, "Asia/Taipei")).toMatchObject({ summary: { id: legacy }, otherSummaries: [] });
    expect(state(m, "Asia/Taipei").summary?.calendarKey).toBeUndefined();
    expect(state(m, "Asia/Taipei").request).toBeDefined();
    const taipei = publish(m, T0 + 1000, { timeZone: "Asia/Taipei" });
    expect(state(m, "Asia/Taipei")).toMatchObject({ summary: { id: taipei }, otherSummaries: [{ id: legacy }] });
  });

  it("lists the other groups' heads newest first", () => {
    const m = machine(join(workspace(), "p"));
    const taipei = publish(m, T0, { timeZone: "Asia/Taipei" });
    const newYork = publish(m, T0 + 2000, { timeZone: "America/New_York" });
    const tokyo = publish(m, T0 + 1000, { timeZone: "Asia/Tokyo" });
    expect(state(m, "UTC").otherSummaries.map((summary) => summary.id)).toEqual([newYork, tokyo, taipei]);
  });

  it("reads the all-projects scope as its own group", () => {
    const m = machine(join(workspace(), "p"));
    const global = publish(m, T0, { timeZone: "UTC", global: true });
    publish(m, T0 + 1, { timeZone: "UTC" });
    expect(state(m, "UTC", { global: true }).summary?.id).toBe(global);
  });
});

// Gate B14 (current-only list half: statements do not grow with groups, no sort). The import VM-step half has no test.
describe("the current-only list reads by the page (F2)", () => {
  function seedGroups(m: Machine, groups: number): void {
    const request = m.db.prepare(
      `INSERT INTO report_synthesis_requests (id, idempotency_key, scope_type, project_id, period, range_from, range_to,
         status, requested_at, source_session_ids_json)
       VALUES (?, ?, 'project', ?, 'day', ?, ?, 'completed', '2026-01-01T00:00:00.000Z', '[]')`,
    );
    const summary = m.db.prepare(
      `INSERT INTO report_summaries (id, request_id, period, range_from, range_to, project_id, title, executive_summary,
         generated_by_agent, prompt_version, created_at)
       VALUES (?, ?, 'day', ?, ?, ?, 't', 'e', 'a', 'v', ?)`,
    );
    m.db.exec("BEGIN");
    for (let index = 0; index < groups; index += 1) {
      const day = new Date(Date.UTC(1990, 0, 1) + index * DAY).toISOString().slice(0, 10);
      request.run(`r${index}`, `k${index}`, m.projectId, day, day);
      summary.run(`s${index}`, `r${index}`, day, day, m.projectId, new Date(T0 + index).toISOString());
    }
    m.db.exec("COMMIT");
  }

  function statements(m: Machine, read: () => void): number {
    let count = 0;
    const prepare = m.db.prepare.bind(m.db);
    const spy = vi.spyOn(m.db, "prepare").mockImplementation((sql: string) => {
      count += 1;
      return prepare(sql);
    });
    try {
      read();
    } finally {
      spy.mockRestore();
    }
    return count;
  }

  it("prepares the same number of statements for 300 and 3,000 groups, and lists the newest heads", () => {
    const counts = [300, 3000].map((groups) => {
      const m = machine(join(workspace(), `p${groups}`));
      seedGroups(m, groups);
      let listed: string[] = [];
      const count = statements(m, () => {
        const result = m.store.listReportSummaries({ projectId: m.projectId, limit: 20 });
        if (result.outcome !== "report_summaries") throw new Error("Expected summaries.");
        listed = result.summaries.map((summary) => summary.id);
      });
      expect(listed).toEqual(Array.from({ length: 20 }, (_, index) => `s${groups - 1 - index}`));
      return count;
    });
    expect(counts[1]).toBe(counts[0]);
    expect(counts[1]).toBeLessThanOrEqual(2 * 20 + 10);
  });

  it("walks past replaced versions and skips a head whose newer versions were replaced by an older one", () => {
    const m = machine(join(workspace(), "p"));
    const a1 = publish(m, T0, { date: "2026-01-01" });
    const b = publish(m, T0 + 10, { date: "2026-01-02" });
    publish(m, T0 + 20, { date: "2026-01-01" });
    const a3 = publish(m, T0 + 30, { date: "2026-01-01" });
    const c = publish(m, T0 + 5, { date: "2026-01-03" });
    const listed = m.store.listReportSummaries({ projectId: m.projectId, limit: 2 });
    if (listed.outcome !== "report_summaries") throw new Error("Expected summaries.");
    expect(listed.summaries.map((summary) => summary.id)).toEqual([a3, b]);
    const all = m.store.listReportSummaries({ projectId: m.projectId });
    if (all.outcome !== "report_summaries") throw new Error("Expected summaries.");
    expect(all.summaries.map((summary) => summary.id)).toEqual([a3, b, c]);
    expect(all.summaries.map((summary) => summary.id)).not.toContain(a1);
  });

  it("walks the list's order on an index, without a sort", () => {
    const m = machine(join(workspace(), "p"));
    for (const filter of ["s.project_id = ?", "(s.project_id IS NULL OR p.status = 'tracked')"]) {
      const plan = m.db
        .prepare(
          `EXPLAIN QUERY PLAN SELECT s.id FROM report_summaries s
           JOIN report_synthesis_requests r ON r.id = s.request_id
           LEFT JOIN projects p ON p.id = s.project_id
           WHERE (s.project_id IS NULL OR p.status = 'tracked') AND ${filter}
           ORDER BY s.created_at DESC, s.id DESC`,
        )
        .all(...(filter.includes("?") ? [m.projectId] : []))
        .map((row) => String((row as { detail: string }).detail))
        .join("\n");
      expect(plan).not.toContain("TEMP B-TREE");
    }
  });
});

describe("retry is one transition (F4)", () => {
  function failed(m: Machine): string {
    clock(T0);
    const requestId = createRequest(m);
    m.db
      .prepare("UPDATE report_synthesis_requests SET status = 'failed', failure_reason = 'x' WHERE id = ?")
      .run(requestId);
    return requestId;
  }

  it("retries a request once: a second retry returns the first retry and creates nothing", () => {
    const m = machine(join(workspace(), "p"));
    const requestId = failed(m);
    const first = m.store.retryReportSynthesisRequest(requestId);
    clock(T0 + 5);
    const second = m.store.retryReportSynthesisRequest(requestId);
    expect(first).toMatchObject({ outcome: "report_synthesis_request_retried", duplicate: false });
    if (first.outcome !== "report_synthesis_request_retried") throw new Error("Expected a retry.");
    expect(second).toMatchObject({
      outcome: "report_synthesis_request_retried",
      duplicate: true,
      previousRequestId: requestId,
      request: { id: first.request.id },
    });
    expect(
      m.db.prepare("SELECT status, COUNT(*) AS n FROM report_synthesis_requests GROUP BY 1 ORDER BY 1").all(),
    ).toEqual([
      { status: "cancelled", n: 1 },
      { status: "pending", n: 1 },
    ]);
    const retryOfRetry = m.store.retryReportSynthesisRequest(first.request.id);
    expect(retryOfRetry).toMatchObject({ outcome: "report_synthesis_retry_rejected", status: "pending" });
  });

  it("lets one of two connections win a retry; the other gets that retry", () => {
    const directory = workspace();
    const root = join(directory, "p");
    mkdirSync(root, { recursive: true });
    const path = join(directory, "wi.sqlite");
    const a = new WorkIntelligenceStore(path);
    stores.push(a);
    const project = a.addProject("Report fixture", root);
    a.updateProject(project.id, { status: "tracked" });
    const b = new WorkIntelligenceStore(path);
    stores.push(b);
    const am: Machine = { store: a, db: (a as unknown as { db: DatabaseSync }).db, projectId: project.id };
    const requestId = failed(am);
    let inner: ReturnType<WorkIntelligenceStore["retryReportSynthesisRequest"]> | undefined;
    const exec = am.db.exec.bind(am.db);
    const spy = vi.spyOn(am.db, "exec").mockImplementation((sql: string) => {
      if (inner === undefined && /BEGIN IMMEDIATE/i.test(sql)) inner = b.retryReportSynthesisRequest(requestId);
      return exec(sql);
    });
    let outer: ReturnType<WorkIntelligenceStore["retryReportSynthesisRequest"]>;
    try {
      outer = a.retryReportSynthesisRequest(requestId);
    } finally {
      spy.mockRestore();
    }
    expect(inner).toMatchObject({ outcome: "report_synthesis_request_retried", duplicate: false });
    if (inner?.outcome !== "report_synthesis_request_retried") throw new Error("Expected a retry.");
    expect(outer).toMatchObject({ duplicate: true, request: { id: inner.request.id } });
    expect(am.db.prepare("SELECT COUNT(*) AS n FROM report_synthesis_requests WHERE status = 'pending'").get()).toEqual(
      { n: 1 },
    );
  });
});
