// The decided decisions are read by the ids of the period's Sessions: the same rows, pages and cursors as a walk that
// reads each Session whole, without its text.
import { describe, expect, it, vi } from "vitest";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import type { SessionRepository } from "../../packages/storage/src/session-repository.js";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";

/** How many decisions each work has; a work that is not in it has none. */
type Decided = ReadonlyMap<number, number>;

const PERIOD = { language: "zh-TW", period: "day", from: "2026-01-01", to: "2026-02-09", timeZone: "UTC" } as const;
/** How many Sessions share each completion time. */
const LEVEL = 7;
/** Enough that a page ends at the 2,000 Sessions it examines before the list does. */
const SESSIONS = 3_600;

const voided = (index: number) => index % 11 === 5;
const inProgress = (index: number) => index % 13 === 6;
const all = Array.from({ length: SESSIONS }, (_, index) => index);
/** The finished works of the tracked projects, the oldest first. */
const finished = all.filter((index) => index % 3 !== 2 && !voided(index) && !inProgress(index));
const each = (works: readonly number[], count: number): Decided => new Map(works.map((index) => [index, count]));

/** `SESSIONS` works over two tracked projects and one that is not. */
function world(decided: Decided) {
  const f = fixture();
  const owners = ["orchard", "harbor", "attic"].map((name) => f.project(name));
  const made = f.store.finalizeSession({
    projectRoot: owners[0]!.root,
    idempotencyKey: "template",
    title: "Template",
    summary: "Synthetic work.",
    completedAt: at(50),
    workSummary: {
      outcomes: [],
      scope: [],
      decisions: [{ text: "Template.", origin: "user_requested" }],
      verification: [],
      nextSteps: [],
    },
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (made.outcome !== "finalized") throw new Error(made.outcome);
  const row = (table: string) => f.db.prepare(`SELECT * FROM ${table}`).get() as Record<string, unknown>;
  const addSession = copyRows(f.db, "sessions", row("sessions"));
  const addDecision = copyRows(f.db, "session_decisions", row("session_decisions"));
  f.db.exec("BEGIN");
  for (const index of all) {
    const id = `work-${index}`;
    const project_id = owners[index % 3]!.id;
    addSession({
      id,
      idempotency_key: id,
      project_id,
      completed_at: new Date(Date.parse(at(0)) + Math.floor(index / LEVEL) * 60_000).toISOString(),
      ...(voided(index) ? { voided_at: at(45) } : {}),
      ...(inProgress(index) ? { verification_json: '{"status":"in_progress"}' } : {}),
    });
    for (let position = 0; position < (decided.get(index) ?? 0); position += 1)
      addDecision({ id: `${id}-${position}`, session_id: id, project_id, position, text: `${id} ${position}` });
  }
  f.db.exec("COMMIT");
  f.store.updateProject(owners[2]!.id, { status: "ignored" });

  /** Every page of the Web's list, with its cursor. */
  const pages = (projectId?: string) => {
    const read = [];
    let cursor: string | undefined;
    do {
      const page = f.store.getReportList("decidedDecisions", { ...PERIOD, projectId, cursor });
      if (page.outcome !== "report_list") throw new Error(page.outcome);
      read.push(page);
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    } while (cursor);
    return read;
  };
  const answer = (projectId?: string) => {
    const report = f.store.getReport({ ...PERIOD, projectId });
    if (report.outcome !== "report") throw new Error(report.outcome);
    return report.decisions;
  };
  /** The same reads with each step of the walk reading its Sessions whole. */
  const readWhole = () => {
    const { sessions } = f.store as unknown as { sessions: SessionRepository };
    vi.spyOn(sessions, "idsAfter").mockImplementation((...step) => sessions.listAfter(...step));
  };
  return { ...f, scopes: [undefined, owners[0]!.id, owners[1]!.id], pages, answer, readWhole };
}

describe("the decided decisions, read by the ids of the Sessions", () => {
  it.each<[string, Decided]>([
    ["none", new Map()],
    ["the oldest work alone", each(finished.slice(0, 1), 1)],
    ["20, all of old works", each(finished.slice(0, 10), 2)],
    ["21, all of old works", new Map([...each(finished.slice(0, 10), 2), [finished[10]!, 1]])],
    [
      "works left out of the report only",
      each(
        all.filter((index) => !finished.includes(index)),
        1,
      ),
    ],
    [
      "every fifth work, in the report or not",
      each(
        all.filter((index) => index % 5 === 0),
        1,
      ),
    ],
    ["every work", each(all, 2)],
  ])("are those of the Sessions read whole: %s", (_name, decided) => {
    const { scopes, pages, answer, readWhole } = world(decided);
    const read = () => scopes.map((projectId) => ({ pages: pages(projectId), answer: answer(projectId) }));
    const byId = read();
    readWhole();
    expect(byId).toEqual(read());
    const total = finished.reduce((sum, index) => sum + (decided.get(index) ?? 0), 0);
    expect(byId[0]!.pages.flatMap(({ items }) => items)).toHaveLength(total);
    expect(byId[0]!.answer).toMatchObject({ total, items: { length: Math.min(20, total) } });
  });

  it("read no text of the Sessions they walk past, a page that ends without a decision included", () => {
    const { db, pages } = world(each(finished.slice(0, 1), 1));
    const { value, totals } = withReadProbe(db, () => pages());
    expect(value).toMatchObject([
      { items: [], total: 1, completeness: { state: "partial" } },
      { items: [{ text: "work-0 0" }], completeness: { state: "complete" } },
    ]);
    expect([...totals.bySql.keys()].filter((sql) => sql.includes("s.summary"))).toEqual([]);
  });
});
