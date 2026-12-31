// The notes of a report: the newest eight are listed, all of the period are counted, and an export lists every one.
import { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import { toAgentReport } from "../../packages/storage/src/report-agent-view.js";
import type { ReportSourcesResult } from "../../packages/core/src/index.js";
import { at, fixture } from "../helpers/repro-fixture.js";

const PERIOD = { language: "zh-TW", period: "day", from: "2026-01-01", to: "2026-01-31", timeZone: "UTC" } as const;

/** Two projects: the first has `count` notes in January, two of them a work, and one in March; the second has three. */
function world(count: number, wording = (index: number) => `Note ${index}`, where = {}) {
  const f = fixture(where);
  const save = (root: string, key: string, day: number, notes: string[]) => {
    const saved = f.store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Work ${key}`,
      summary: "Synthetic work.",
      completedAt: at(day),
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
      events: notes.map((summary, index) => ({ type: "note" as const, summary, occurredAt: at(day, index) })),
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  };
  const [orchard, harbour] = [f.project("orchard"), f.project("harbour")];
  for (let index = 0; index < count; index += 2) {
    save(orchard.root, `o-${index}`, index / 2, [index, index + 1].filter((at) => at < count).map(wording));
  }
  save(orchard.root, "later", 70, ["Note of March"]);
  save(harbour.root, "h-0", 3, ["Harbour 0", "Harbour 1", "Harbour 2"]);
  // What the server writes itself is no note of the Agent's.
  f.db
    .prepare(
      `INSERT INTO work_events (id, session_id, type, summary, occurred_at, origin)
       SELECT 'by-server', id, 'note', 'Written by the server', completed_at, 'server' FROM sessions WHERE project_id = ? LIMIT 1`,
    )
    .run(orchard.id);
  const scope = { ...PERIOD, projectId: orchard.id };
  const report = (options: object = scope) => {
    const read = f.store.getReport({ ...PERIOD, ...options });
    if (read.outcome !== "report") throw new Error(read.outcome);
    return read;
  };
  const exported = (format: "markdown" | "json") => {
    const file = f.store.exportReport({ ...scope, format });
    if (file.outcome !== "report_export") throw new Error(file.outcome);
    return file;
  };
  return { ...f, scope, report, exported };
}

describe("the notes of a report", () => {
  it.each([
    [0, 0],
    [7, 7],
    [8, 8],
    [9, 8],
    [11, 8],
    [20, 8],
  ])("of %i notes lists %i and counts all, in the report and on its page", (count, listed) => {
    const { store, report, scope } = world(count);
    const page = store.getReportPage(scope);
    if (page.outcome !== "report") throw new Error(page.outcome);
    for (const { notes } of [report(), page]) {
      expect([notes.total, notes.items.length]).toEqual([count, listed]);
      expect(notes.items.map(({ summary }) => summary)).toEqual(
        Array.from({ length: listed }, (_, index) => `Note ${count - 1 - index}`),
      );
    }
  });

  it("counts within the period and the project that are asked for", () => {
    const { report, scope } = world(20);
    expect(report().notes.total).toBe(20);
    expect(report({}).notes.total).toBe(23);
    expect(report({ ...scope, to: "2026-03-31" }).notes.total).toBe(21);
    expect(report({ ...scope, from: "2026-01-06" }).notes.total).toBe(10);
  });

  it("lists every note in both exports", () => {
    const { exported } = world(20);
    const file = exported("json");
    expect([file.report.notes.total, file.report.notes.items.length]).toEqual([20, 20]);
    const section = exported("markdown").content.split("## 工作結語與備註\n")[1]!.split("\n## ")[0]!;
    expect(section.match(/^- /gm)).toHaveLength(20);
    expect(section).not.toContain("Written by the server");
  });

  it("lists and counts from one snapshot, whatever is written between the two reads", () => {
    const { db, report } = world(20, undefined, { onDisk: true });
    const other = new DatabaseSync(db.location()!);
    const prepare = db.prepare.bind(db);
    let removed = 0;
    const spy = vi.spyOn(db, "prepare").mockImplementation((sql) => {
      if (/COUNT\(\*\) AS total\s.*'closing'/s.test(sql) && removed === 0)
        removed = Number(other.prepare("DELETE FROM work_events WHERE summary = 'Note 0'").run().changes);
      return prepare(sql);
    });
    const { notes } = report();
    spy.mockRestore();
    other.close();
    expect([removed, notes.total, report().notes.total]).toEqual([1, 20, 19]);
  });

  it("counts what an Agent's answer drops from all the notes, not from the eight a report lists", () => {
    const { store, scope } = world(20, (index) => `Note ${index} ${"long ".repeat(300)}`);
    const read = store.getReportSources({ ...scope, limit: 1 }) as ReportSourcesResult;
    const answer = toAgentReport(read, 9_000, store.sessionSources());
    if (!("notes" in answer)) throw new Error("expected the first page");
    const { notes, projection } = answer;
    expect(notes.items.length).toBeLessThan(8);
    expect(notes.items.length + projection.budgetOmitted.notes!).toBe(20);
  });
});
