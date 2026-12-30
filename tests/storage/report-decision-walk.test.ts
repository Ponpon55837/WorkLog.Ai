// The decided decisions are read by the ids of the period's Sessions: the same rows, pages and cursors as a walk that
// reads each Session whole, without its text.
import { describe, expect, it } from "vitest";
import {
  CALENDAR_RANGE_RULES,
  isCalendarRangeIssue,
  resolveCalendarRange,
  type SessionDecisionRecord,
} from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { ReportListReader } from "../../packages/storage/src/report-lists.js";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";

type Sessions = ConstructorParameters<typeof ReportListReader>[1];
type Place = Partial<Record<"voided_at" | "verification_json", string>>;

const RANGE = resolveCalendarRange({ from: "2026-01-01", to: "2026-02-09" }, "UTC", CALENDAR_RANGE_RULES.report);
if (isCalendarRangeIssue(RANGE)) throw new Error(RANGE.reason);
/** How many Sessions share each completion time. */
const LEVEL = 7;
/** Enough that a page ends at the 2,000 Sessions it examines before the list does. */
const SESSIONS = 3_600;

/** `SESSIONS` works over two tracked projects and one that is not, with a decision in the works `decided` names. */
function world(decided: ReadonlySet<number>) {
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
  for (let index = 0; index < SESSIONS; index += 1) {
    const project_id = owners[index % 3]!.id;
    const time = new Date(Date.parse(RANGE.start) + Math.floor(index / LEVEL) * 60_000).toISOString();
    const place: Place =
      index % 11 === 5
        ? { voided_at: at(45) }
        : index % 13 === 6
          ? { verification_json: '{"status":"in_progress"}' }
          : {};
    const id = `work-${index}`;
    addSession({ id, idempotency_key: id, project_id, completed_at: time, ...place });
    for (const position of decided.has(index) ? [0, 1] : [])
      addDecision({ id: `${id}-${position}`, session_id: id, project_id, position, text: `${id} ${position}` });
  }
  f.db.exec("COMMIT");
  f.store.updateProject(owners[2]!.id, { status: "ignored" });

  const sessions = (f.store as unknown as { sessions: Sessions }).sessions;
  const whole: Sessions = {
    keyOf: (id) => sessions.keyOf(id),
    listAfter: (...step) => sessions.listAfter(...step),
    idsAfter: (...step) => sessions.listAfter(...step),
    listSpanningReport: (...read) => sessions.listSpanningReport(...read),
  };
  return { ...f, owners, byId: new ReportListReader(f.db, sessions), whole: new ReportListReader(f.db, whole) };
}

/** Every page of the list, with its cursor. */
function pages(reader: ReportListReader, projectId?: string) {
  const read: unknown[] = [];
  const items: SessionDecisionRecord[] = [];
  let cursor: string | undefined;
  do {
    const page = reader.list("decidedDecisions", { range: RANGE, projectId }, { cursor });
    if (page.outcome !== "report_list") throw new Error(page.outcome);
    read.push(page);
    items.push(...page.items);
    cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
  } while (cursor);
  return { read, items };
}

/** Whether the report counts work `index` as finished work of a tracked project. */
const listed = (index: number) => index % 3 !== 2 && index % 11 !== 5 && index % 13 !== 6;
const all = Array.from({ length: SESSIONS }, (_, index) => index);
const finished = all.filter(listed);

describe("the decided decisions, read by the ids of the Sessions", () => {
  it.each([
    ["none", new Set<number>()],
    ["the oldest work alone", new Set(finished.slice(0, 1))],
    ["20 decisions, the oldest", new Set(finished.slice(0, 10))],
    ["one work more", new Set(finished.slice(0, 11))],
    ["works left out of the report only", new Set(all.filter((index) => !listed(index)))],
    ["every fifth work, listed or not", new Set(all.filter((index) => index % 5 === 0))],
    ["every work", new Set(all)],
  ])("are those of the Sessions read whole: %s", (_name, decided) => {
    const { byId, whole, owners } = world(decided);
    for (const projectId of [undefined, ...owners.map(({ id }) => id)]) {
      const found = pages(byId, projectId);
      expect(found.read).toEqual(pages(whole, projectId).read);
      for (const limit of [1, 20, 21, undefined])
        expect(byId.decisions({ range: RANGE, projectId }, limit)).toEqual(
          whole.decisions({ range: RANGE, projectId }, limit),
        );
    }
    expect(pages(byId).items).toHaveLength(finished.filter((index) => decided.has(index)).length * 2);
  });

  it("read no text of the Sessions they walk past, a page that ends without a decision included", () => {
    const { db, byId } = world(new Set(finished.slice(0, 1)));
    expect(pages(byId).read).toMatchObject([
      { items: [], completeness: { state: "partial" } },
      { items: [{ position: 0 }, { position: 1 }], completeness: { state: "complete" } },
    ]);
    const { totals } = withReadProbe(db, () => byId.decisions({ range: RANGE }, 20));
    expect([...totals.bySql.keys()].filter((sql) => sql.includes("s.summary"))).toEqual([]);
  });
});
