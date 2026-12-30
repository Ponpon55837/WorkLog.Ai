// The report's two Knowledge numbers: created in the period, and revised in it (superseded or contradicted, each item
// once). The counts are asked for by the Web report page only.
import { describe, expect, it } from "vitest";
import { capture, explain } from "../helpers/query-plan.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

const AT = "2031-03-15T12:00:00.000Z";
const BEFORE = "2031-01-01T00:00:00.000Z";

function setup() {
  const f = fixture();
  const main = f.project("main");
  const second = f.project("second");
  const session = f.finalize(main, "s", { completedAt: AT, files: [] });
  const template = f.store.recordKnowledge(
    {
      projectRoot: main.root,
      title: "template",
      body: "body",
      sessionId: session,
      idempotencyKey: "template",
      kind: "pattern",
    },
    "agent",
  );
  if (template.outcome !== "knowledge_recorded") throw new Error(`Expected Knowledge: ${template.outcome}`);
  const row = f.db.prepare("SELECT * FROM knowledge WHERE id = ?").get(template.knowledge.id) as Record<
    string,
    unknown
  >;
  const add = copyRows(f.db, "knowledge", row);
  f.db.prepare("UPDATE knowledge SET created_at = ? WHERE id = ?").run("2020-01-01T00:00:00.000Z", row.id as string);
  const item = (
    id: string,
    options: { at?: string; project?: string; status?: "active" | "archived"; supersedes?: string } = {},
  ) => {
    add({
      id,
      project_id: options.project ?? main.id,
      session_id: null,
      created_at: options.at ?? BEFORE,
      status: options.status ?? "active",
      supersedes_id: options.supersedes ?? null,
      idempotency_key: id,
    });
  };
  return { f, main, second, item };
}

/** A contradiction names a Session: one row per (Knowledge, Session, kind). */
function contradict(
  f: Fixture,
  knowledgeId: string,
  projectId: string,
  sessionId: string,
  at: string,
  reversed = false,
): void {
  f.db
    .prepare(
      `INSERT INTO knowledge_feedback (id, knowledge_id, project_id, session_id, kind, occurred_at, reversed_at)
       VALUES (?, ?, ?, ?, 'contradicted', ?, ?)`,
    )
    .run(`c-${knowledgeId}-${at}`, knowledgeId, projectId, sessionId, at, reversed ? at : null);
}

const counts = (f: Fixture, extra: Record<string, unknown> = {}) => {
  const result = f.store.getReportPage({
    language: "zh-TW",
    period: "week",
    from: "2031-03-01",
    to: "2031-03-31",
    timeZone: "UTC",
    knowledgeCounts: true,
    ...extra,
  });
  if (result.outcome !== "report") throw new Error(`Expected a report: ${result.outcome}`);
  return result.knowledge;
};

describe("the Knowledge a report period kept and revised", () => {
  it("counts an item both superseded and contradicted once, and no withdrawn contradiction", () => {
    const { f, main, item } = setup();
    const by = f.finalize(main, "by", { completedAt: AT, files: [] });
    item("both", { status: "archived" });
    item("successor", { at: AT, supersedes: "both" });
    contradict(f, "both", main.id, by, AT);
    item("withdrawn");
    contradict(f, "withdrawn", main.id, by, AT, true);
    item("contradicted");
    contradict(f, "contradicted", main.id, by, AT);
    expect(counts(f)).toEqual({ created: 1, revised: 2 });
  });

  it("includes the period's start and not its end", () => {
    const { f, main, item } = setup();
    const by = f.finalize(main, "by", { completedAt: AT, files: [] });
    const edges = [
      "2031-02-28T23:59:59.999Z",
      "2031-03-01T00:00:00.000Z",
      "2031-03-31T23:59:59.999Z",
      "2031-04-01T00:00:00.000Z",
    ];
    edges.forEach((at, index) => {
      item(`new-${index}`, { at });
      item(`old-${index}`, { status: "archived" });
      item(`next-${index}`, { at, supersedes: `old-${index}` });
      item(`wrong-${index}`);
      contradict(f, `wrong-${index}`, main.id, by, at);
    });
    // Two edges are inside: each gives a created item, its successor, one superseded and one contradicted item.
    expect(counts(f)).toEqual({ created: 4, revised: 4 });
  });

  it.each([
    // Clocks go forward on 9 March 2031 in New York: the day is 23 hours long.
    ["2031-03-09", "2031-03-09T05:00:00.000Z", "2031-03-10T04:00:00.000Z"],
    // And back on 2 November: 25 hours.
    ["2031-11-02", "2031-11-02T04:00:00.000Z", "2031-11-03T05:00:00.000Z"],
  ])("cuts a daylight-saving day at its own midnights: %s", (date, start, end) => {
    const { f, item } = setup();
    const before = (instant: string) => new Date(Date.parse(instant) - 1).toISOString();
    item("early", { at: before(start) });
    item("first", { at: start });
    item("last", { at: before(end) });
    item("next", { at: end });
    expect(counts(f, { period: "day", date, from: undefined, to: undefined, timeZone: "America/New_York" })).toEqual({
      created: 2,
      revised: 0,
    });
  });

  it("counts archived items as created, and supersedes only what the rule archived, inside one project", () => {
    const { f, main, second, item } = setup();
    item("gone", { at: AT, status: "archived" });
    // A successor that replaces nothing: the earlier item stays active (a cycle, or the successor was archived first).
    item("kept");
    item("late", { at: AT, supersedes: "kept", status: "archived" });
    // A successor of another project supersedes nothing.
    item("other", { status: "archived" });
    item("across", { at: AT, project: second.id, supersedes: "other" });
    expect(counts(f)).toEqual({ created: 3, revised: 0 });
    expect(counts(f, { projectId: main.id })).toEqual({ created: 2, revised: 0 });
    expect(counts(f, { projectId: second.id })).toEqual({ created: 1, revised: 0 });
  });

  it("counts the tracked projects in scope, a paused one not at all", () => {
    const { f, second, item } = setup();
    const by = f.finalize(second, "by", { completedAt: AT, files: [] });
    item("mine", { at: AT });
    item("theirs", { at: AT, project: second.id });
    contradict(f, "theirs", second.id, by, AT);
    expect(counts(f)).toEqual({ created: 2, revised: 1 });
    expect(counts(f, { projectId: second.id })).toEqual({ created: 1, revised: 1 });
    f.store.updateProject(second.id, { status: "paused" });
    expect(counts(f)).toEqual({ created: 1, revised: 0 });
  });

  it("is read by index ranges, and only when asked for", () => {
    const { f, item } = setup();
    item("mine", { at: AT });
    const knowledge = /FROM json_each[\s\S]*knowledge|AS revised/;
    const asked = capture(f.db, knowledge, () => void counts(f));
    const counted = asked.filter((call) => /AS revised/.test(call.sql));
    expect(counted).toHaveLength(1);
    const plan = explain(f.db, counted[0]!);
    for (const index of ["project_created_walk", "project_superseding", "feedback_project_occurred_walk"]) {
      expect(plan).toMatch(
        new RegExp(`SEARCH \\w+ USING (COVERING )?INDEX idx_knowledge_${index} \\(project_id=\\? AND`),
      );
    }
    expect(counts(f, { knowledgeCounts: undefined })).toBeUndefined();
    const unasked = capture(f.db, knowledge, () => void counts(f, { knowledgeCounts: false }));
    expect(unasked.filter((call) => /AS revised/.test(call.sql))).toHaveLength(0);
  });
});
