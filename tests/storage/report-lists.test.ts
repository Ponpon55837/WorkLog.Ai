// A report the Web reads to its last row: its numbers and totals are those of the whole period, whatever a page holds (#659).
import { describe, expect, it } from "vitest";
import {
  REPORT_LISTS,
  type ReportEvidenceKind,
  type ReportListItems,
  type ReportListName,
} from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { JANUARY, seedPeriod } from "../helpers/report-period.js";
import { fixture, type Fixture } from "../helpers/repro-fixture.js";

const START = "2030-01-01T00:00:00.000Z";
const END = "2030-02-01T00:00:00.000Z";
type Filter = { evidenceKind?: ReportEvidenceKind; evidenceQuery?: string; projectId?: string };

function page(f: Fixture, filter: Filter = {}) {
  const report = f.store.getReportPage({ ...JANUARY, ...filter });
  if (report.outcome !== "report") throw new Error(report.outcome);
  return report;
}

const idsOf = <Name extends ReportListName>(list: Name, items: readonly ReportListItems[Name][]): string[] =>
  list === "evidence"
    ? (items as readonly ReportListItems["evidence"][]).flatMap(({ evidence }) =>
        evidence.map(({ kind, sessionId, reference, label }) => [kind, sessionId, reference, label].join()),
      )
    : (items as readonly { id: string }[]).map(({ id }) => id);

/** Every row of a list from `cursor` on, its first total, and how many pages it took; `between` runs after each page. */
function readOn(
  f: Fixture,
  list: ReportListName,
  { cursor, between, ...filter }: Filter & { cursor?: string; between?: () => void } = {},
) {
  const ids: string[] = [];
  let total: number | undefined;
  let pages = 0;
  let next = cursor;
  do {
    const read = f.store.getReportList(list, { ...JANUARY, ...filter, cursor: next });
    if (read.outcome !== "report_list") return { ids, total, pages, refused: read };
    ids.push(...idsOf(list, read.items));
    if (next === undefined) total = read.total;
    pages += 1;
    next = "nextCursor" in read.completeness ? read.completeness.nextCursor : undefined;
    between?.();
  } while (next);
  return { ids, total, pages, refused: undefined };
}

interface Row {
  id: string;
  completed_at: string;
  started_at: string | null;
  updated_at: string;
  status: string | null;
  gaps: number;
  files: number;
  events: number;
}

/** The period counted one plain statement at a time from the tables, without the code under test. */
function truth(f: Fixture) {
  const all = f.db
    .prepare(
      `SELECT id, completed_at, started_at, updated_at, json_extract(verification_json, '$.status') AS status,
              COALESCE(json_array_length(verification_json, '$.gaps'), 0) AS gaps,
              json_array_length(changed_files_json) AS files,
              (SELECT COUNT(*) FROM work_events WHERE session_id = sessions.id) AS events
       FROM sessions WHERE voided_at IS NULL ORDER BY completed_at DESC, walk_seq DESC`,
    )
    .all() as unknown as Row[];
  const inside = (at: string) => at >= START && at < END;
  const finished = all.filter(({ status }) => status !== "in_progress");
  const sessions = finished.filter((row) => inside(row.completed_at));
  const ids = (rows: readonly Row[]) => rows.map(({ id }) => id);
  const place = new Map(ids(sessions).map((id, index) => [id, index]));
  const decisions = (
    f.db.prepare("SELECT id, session_id, review_status FROM session_decisions ORDER BY position").all() as {
      id: string;
      session_id: string;
      review_status: string;
    }[]
  )
    .filter(({ session_id }) => place.has(session_id))
    .sort((left, right) => place.get(left.session_id)! - place.get(right.session_id)!);
  const count = (table: string, extra = "") =>
    (
      f.db
        .prepare(
          `SELECT session_id FROM ${table} WHERE TRUE ${extra} GROUP BY session_id, ${extra ? "session_id" : "id"}`,
        )
        .all() as {
        session_id: string;
      }[]
    ).filter(({ session_id }) => place.has(session_id)).length;
  const evidence = {
    handoff: count("raw_snapshots", "AND kind = 'handoff'"),
    verification: sessions.filter(({ status }) => status !== null).length,
    "changed-files": sessions.filter(({ files }) => files > 0).length,
    event: count("work_events", "AND type IN ('verification', 'note', 'closing')"),
    attached: count("evidence"),
  };
  return {
    lists: {
      sessions: ids(sessions),
      unverified: ids(sessions.filter(({ files, status, gaps }) => files > 0 && (status !== "passed" || gaps > 0))),
      startedEarlier: ids(sessions.filter(({ started_at }) => started_at !== null && started_at < START)),
      continuedLater: ids(finished.filter((row) => row.completed_at >= END && (row.started_at ?? END) < END)),
      updatedInPeriod: ids(finished.filter((row) => row.completed_at < START && inside(row.updated_at))),
      inProgress: ids(all.filter(({ status, completed_at }) => status === "in_progress" && inside(completed_at))),
      pendingDecisions: decisions.filter((row) => row.review_status === "pending").map(({ id }) => id),
      decidedDecisions: decisions.filter((row) => row.review_status !== "pending").map(({ id }) => id),
    },
    evidence,
    events: sessions.reduce((sum, row) => sum + row.events, 0),
    days: sessions.reduce((days, { completed_at }) => {
      const day = completed_at.slice(0, 10);
      return days.set(day, (days.get(day) ?? 0) + 1);
    }, new Map<string, number>()),
    status: (status: string | null) => sessions.filter((row) => row.status === status).length,
    risks: Object.entries({
      not_supplied: (row: Row) => row.status === null,
      not_run: (row: Row) => row.status === "not_run",
      failed: (row: Row) => row.status === "failed",
      gaps: (row: Row) => row.status === "passed" && row.gaps > 0,
      no_handoff: ({ id }: Row) => !f.db.prepare("SELECT 1 FROM raw_snapshots WHERE session_id = ?").get(id),
      no_files: (row: Row) => row.files === 0,
    }).flatMap(([code, holds]) => {
      const held = sessions.filter(holds);
      const withoutFiles = held.filter(({ files }) => files === 0).length;
      return held.length ? [[code, held.length, withoutFiles, held[0]!.id]] : [];
    }),
  };
}

describe.each([0, 1, 200, 201, 450])("a period of %i finished Sessions", (total) => {
  const seeded = (beside = 25) => {
    const f = fixture();
    seedPeriod(f, total, { beside: Math.min(beside, total) });
    return { f, expected: truth(f) };
  };

  it("counts every number over the whole period", () => {
    const { f, expected } = seeded();
    const report = page(f);
    expect(report.totals).toMatchObject({
      sessions: total,
      events: expected.events,
      verification: {
        passed: expected.status("passed"),
        failed: expected.status("failed"),
        not_run: expected.status("not_run"),
        not_supplied: expected.status(null),
      },
    });
    expect(report.projects.reduce((sum, { sessionCount }) => sum + sessionCount, 0)).toBe(total);
    expect(report.agentAutonomousDecisions.pending).toBe(expected.lists.pendingDecisions.length);
    expect(report.days.map(({ date, sessions }) => [date, sessions])).toEqual([...expected.days].sort());
    const inDays = (state: "passed" | "failed" | "partial") => report.days.reduce((sum, day) => sum + day[state], 0);
    expect([inDays("passed"), inDays("failed"), inDays("partial")]).toEqual([
      report.totals.verification.passed,
      report.totals.verification.failed,
      report.totals.passedWithGaps,
    ]);
    expect(
      report.risks.map((risk) => [risk.code, risk.sourceSessionCount, risk.withoutFiles, risk.newestSessionId]),
    ).toEqual(expected.risks);
    expect(report.completeness.state).not.toBe("partial");
  });

  it("goes on from the page's lists to their last row, none twice and none left out", () => {
    const { f, expected } = seeded();
    const report = page(f);
    const shown = {
      sessions: report.sessions,
      ...report.spanning,
      inProgress: report.inProgress.sessions,
    };
    for (const [list, items] of Object.entries(shown) as [keyof typeof shown, { id: string }[]][]) {
      const { total: counted, nextCursor } = report.lists[list];
      const rest = nextCursor ? readOn(f, list, { cursor: nextCursor }).ids : [];
      expect([list, counted]).toEqual([list, expected.lists[list].length]);
      expect([list, ...items.map(({ id }) => id), ...rest]).toEqual([list, ...expected.lists[list]]);
    }
  });

  it("reads every list on its own to its true total", () => {
    const { f, expected } = seeded();
    for (const list of REPORT_LISTS) {
      if (list === "evidence") continue;
      const { ids, total: counted } = readOn(f, list);
      expect([list, counted, ...ids]).toEqual([list, expected.lists[list].length, ...expected.lists[list]]);
    }
  });

  it("counts the evidence of every kind as many as it lists", () => {
    const { f, expected } = seeded();
    const kinds = Object.entries(expected.evidence) as [ReportEvidenceKind, number][];
    for (const [evidenceKind, count] of kinds) {
      const { ids, total: counted } = readOn(f, "evidence", { evidenceKind });
      expect([evidenceKind, counted, ids.length, new Set(ids).size]).toEqual([evidenceKind, count, count, count]);
    }
    const every = readOn(f, "evidence");
    expect([every.total, every.ids.length]).toEqual(Array(2).fill(kinds.reduce((sum, [, count]) => sum + count, 0)));
  });
});

describe("what lies past the first 200 Sessions", () => {
  it("names the newest note of the period though its Session is the oldest", () => {
    const f = fixture();
    seedPeriod(f, 201);
    f.db
      .prepare("INSERT INTO work_events (id, session_id, type, summary, occurred_at) VALUES (?, ?, 'note', ?, ?)")
      .run("late", "s-0", "Said last.", "2030-01-31T23:59:59.000Z");
    expect(page(f).notes.items[0]).toMatchObject({ sessionId: "s-0", summary: "Said last." });
  });

  it.each([
    [0, 0],
    [1, 0],
    [9, 0],
    [201, 0],
    [260, 0],
    [260, 258],
    [260, 197],
  ])("names the newest notes of %i Sessions of which the newest %i say nothing", (total, silent) => {
    const f = fixture();
    seedPeriod(f, total, { beside: Math.min(total, 3) });
    const silence = f.db.prepare("DELETE FROM work_events WHERE session_id = ?");
    for (let index = total - silent; index < total; index += 1) silence.run(`s-${index}`);
    // Few distinct times, unrelated to the order of the Sessions, so notes tie also at the last one named.
    const place = f.db.prepare("UPDATE work_events SET occurred_at = ? WHERE id = ?");
    const events = f.db.prepare("SELECT id FROM work_events ORDER BY id").all() as { id: string }[];
    events.forEach(({ id }, index) => place.run(`2030-01-${10 + ((index * 37) % 19)}T00:00:00.000Z`, id));
    const newest = f.db
      .prepare(
        `SELECT s.id AS sessionId, e.summary FROM work_events e JOIN sessions s ON s.id = e.session_id
         WHERE s.completed_at >= ? AND s.completed_at < ? AND e.type IN ('note', 'closing')
           AND json_extract(s.verification_json, '$.status') IS NOT 'in_progress'
         ORDER BY e.occurred_at DESC, e.id DESC LIMIT 8`,
      )
      .all(START, END);
    expect(page(f).notes.items.map(({ sessionId, summary }) => ({ sessionId, summary }))).toEqual(newest);
  });

  it("finds evidence only the 300th Session has, and counts it before it is read", () => {
    const f = fixture();
    seedPeriod(f, 450);
    f.db
      .prepare(
        "INSERT INTO evidence (id, session_id, project_id, kind, reference, captured_at) SELECT ?, id, project_id, 'test', ?, completed_at FROM sessions WHERE id = 's-150'",
      )
      .run("rare", "needle-in-the-period");
    const filter = { evidenceQuery: "NEEDLE" };
    const first = f.store.getReportList("evidence", { ...JANUARY, ...filter });
    expect(first).toMatchObject({ total: 1 });
    expect(readOn(f, "evidence", filter).ids).toEqual([expect.stringContaining("s-150,needle-in-the-period")]);
  });

  it.each([
    ["no text", "zzqxnomatch"],
    ["a text of every Session", "session"],
  ])("reads the evidence of each Session once for the first page and the total of %s", (_name, evidenceQuery) => {
    const f = fixture();
    seedPeriod(f, 450);
    const read = () => f.store.getReportList("evidence", { ...JANUARY, evidenceQuery });
    const { value, totals } = withReadProbe(f.store.databaseHandle, read);
    const reads = [...totals.bySql].filter(([sql]) => /FROM .*evidence/.test(sql)).map(([, work]) => work.executions);
    expect(reads.length).toBeGreaterThan(0);
    expect(new Set(reads)).toEqual(new Set([5]));
    expect(value).toMatchObject({ total: readOn(f, "evidence", { evidenceQuery }).ids.length });
  });

  it("reads the projects once for all the steps of one answer", () => {
    const f = fixture();
    seedPeriod(f, 450);
    const read = () => f.store.getReportList("evidence", { ...JANUARY, evidenceQuery: "zzqxnomatch" });
    const { totals } = withReadProbe(f.store.databaseHandle, read);
    const reads = [...totals.bySql].filter(([sql]) => /^SELECT (p\.id, p\.name|tracked\.value AS id) FROM /.test(sql));
    expect(reads.map(([, { executions }]) => executions)).toEqual([1, 1]);
  });

  it("pages 250 Sessions of one millisecond", () => {
    const f = fixture();
    seedPeriod(f, 250, { completedAt: () => "2030-01-15T12:00:00.000Z" });
    const expected = truth(f).lists;
    for (const list of ["sessions", "pendingDecisions", "decidedDecisions", "unverified"] as const)
      expect(readOn(f, list).ids).toEqual(expected[list]);
  });

  it("lists one project's rows alone", () => {
    const f = fixture();
    const { projects } = seedPeriod(f, 450, { beside: 25 });
    const report = page(f, { projectId: projects[1]!.id });
    const { ids, total } = readOn(f, "sessions", { projectId: projects[1]!.id });
    expect([total, ids.length, report.totals.sessions]).toEqual([90, 90, 90]);
    expect(ids.every((id) => Number(id.slice(2)) % 5 === 0)).toBe(true);
    expect(readOn(f, "pendingDecisions", { projectId: projects[0]!.id })).toMatchObject({ total: 0, ids: [] });
  });
});

describe("a period that changes while its lists are read", () => {
  const changes: [string, (f: Fixture, root: string) => void][] = [
    [
      "a Session is added",
      (f, root) => f.finalize({ root }, "added", { completedAt: "2030-01-10T00:00:00.000Z", files: ["src/new.ts"] }),
    ],
    [
      "a Session is voided",
      (f) => {
        expect(f.store.setSessionVoid({ sessionId: "s-440", voided: true, reason: "Recorded twice." }).outcome).toBe(
          "session_void_updated",
        );
      },
    ],
    [
      "a Session's completion moves past the page",
      (f) => {
        const moved = f.store.updateSessionMetadata({
          sessionId: "s-440",
          completedAt: "2030-01-03T00:00:00.000Z",
        });
        expect(moved.outcome).toBe("updated");
      },
    ],
  ];

  it.each(changes)("refuses the next page after %s, and starts again whole", (_name, change) => {
    const f = fixture();
    const { projects } = seedPeriod(f, 450, { beside: 25 });
    const report = page(f);
    const listed = REPORT_LISTS.flatMap((list) => {
      const first = f.store.getReportList(list, JANUARY);
      if (first.outcome !== "report_list") throw new Error(first.outcome);
      return "nextCursor" in first.completeness && first.completeness.nextCursor
        ? [[list, first.completeness.nextCursor] as const]
        : [];
    });
    expect(listed).toHaveLength(REPORT_LISTS.length);
    change(f, projects[0]!.root);
    for (const [list, cursor] of [...listed, ["sessions", report.lists.sessions.nextCursor!] as const])
      expect(readOn(f, list, { cursor }).refused).toEqual({ outcome: "invalid_cursor", reason: "data_changed" });
    const expected = truth(f).lists;
    expect(readOn(f, "sessions").ids).toEqual(expected.sessions);
    expect(readOn(f, "unverified").ids).toEqual(expected.unverified);
  });

  it("refuses a cursor of another list or another filter", () => {
    const f = fixture();
    seedPeriod(f, 201);
    const cursor = page(f).lists.sessions.nextCursor;
    const refused = { outcome: "invalid_cursor", reason: "other_query" };
    expect(readOn(f, "unverified", { cursor }).refused).toEqual(refused);
    expect(readOn(f, "sessions", { cursor, evidenceKind: "event" }).refused).toEqual(refused);
  });
});
