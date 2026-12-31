// The decisions and the notes of a report: each under its own name, the decisions as the two lists of the Web hold them.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { WorkReport, WorkSummaryDecisionInput } from "../../packages/core/src/index.js";
import { at, copyRows, fixture } from "../helpers/repro-fixture.js";

interface Work {
  decisions?: WorkSummaryDecisionInput[];
  notes?: string[];
}

const PERIOD = { language: "zh-TW", period: "day", from: "2026-01-01", to: "2026-03-31", timeZone: "UTC" } as const;
const chosen = (text: string) => ({ text, origin: "user_requested" as const });
const waiting = (text: string) => ({ text, origin: "agent_autonomous" as const });

/** One finished work a day in one project, the first one on the first day. */
function world(works: readonly Work[]) {
  const f = fixture();
  const owner = f.project("orchard");
  const sessions = works.map(({ decisions = [], notes = [] }, day) => {
    const result = f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: `work-${day}`,
      title: `Work ${day}`,
      summary: "Synthetic work.",
      completedAt: at(day),
      workSummary: { outcomes: [], scope: [], decisions, verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed" },
      events: notes.map((summary) => ({ type: "note" as const, summary, occurredAt: at(day) })),
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  });
  const report = (): WorkReport => {
    const read = f.store.getReport(PERIOD);
    if (read.outcome !== "report") throw new Error(read.outcome);
    return read;
  };
  /** Every row and the total of one of the Web's lists. */
  const web = (list: "pendingDecisions" | "decidedDecisions") => {
    const ids: string[] = [];
    let total = 0;
    let cursor: string | undefined;
    do {
      const page = f.store.getReportList(list, { ...PERIOD, ...(cursor ? { cursor } : {}) });
      if (page.outcome !== "report_list") throw new Error(page.outcome);
      total = page.total ?? total;
      ids.push(...page.items.map(({ id }) => id));
      cursor = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    } while (cursor);
    return { ids, total };
  };
  const markdown = () => {
    const file = f.store.exportReport({ ...PERIOD, format: "markdown" });
    if (file.outcome !== "report_export") throw new Error(file.outcome);
    return (heading: string) => file.content.split(`## ${heading}\n`)[1]!.split("\n## ")[0]!.trim();
  };
  return { ...f, owner, sessions, report, web, markdown };
}

const texts = (rows: ReadonlyArray<{ text: string }>) => rows.map(({ text }) => text);

describe("a report's decisions and notes", () => {
  it("has no decision in a period with notes only", () => {
    const { report, markdown } = world([{ notes: ["Handed over."] }]);
    expect(report().decisions).toEqual({ total: 0, items: [] });
    expect(report().notes).toMatchObject({ total: 1, items: [{ summary: "Handed over.", sessionTitle: "Work 0" }] });
    expect(markdown()("決策")).toBe("這段期間沒有決策。");
    expect(markdown()("工作結語與備註")).toContain("Handed over.");
  });

  it("has no note in a period with decisions only, and names the source and the review of each decision", () => {
    const { report, sessions, owner, markdown } = world([
      { decisions: [chosen("Keep one table."), waiting("Cut at 20 rows.")] },
    ]);
    const source = { sessionId: sessions[0], sessionTitle: "Work 0", projectId: owner.id };
    const { decisions, notes } = report();
    expect(notes).toEqual({ total: 0, items: [] });
    expect(decisions.total).toBe(2);
    expect(decisions.items).toHaveLength(2);
    expect(decisions.items).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          ...source,
          text: "Keep one table.",
          origin: "user_requested",
          reviewStatus: "confirmed",
        }),
        expect.objectContaining({
          ...source,
          text: "Cut at 20 rows.",
          origin: "agent_autonomous",
          reviewStatus: "pending",
        }),
      ]),
    );
    expect(markdown()("決策")).toMatch(/Keep one table\\?\..*使用者要求.*Work 0/);
    expect(markdown()("決策")).toMatch(/Cut at 20 rows\\?\..*待確認.*Work 0/);
    expect(markdown()("工作結語與備註")).toBe("這段期間沒有結語與備註。");
  });

  it("keeps the two apart when a period has both, the newest work first", () => {
    const { report } = world([
      { decisions: [chosen("First.")], notes: ["Note one."] },
      { decisions: [waiting("Second.")] },
      { decisions: [chosen("Third.")], notes: ["Note two."] },
    ]);
    expect(texts(report().decisions.items)).toEqual(["Third.", "Second.", "First."]);
    expect(report().notes.items.map(({ summary }) => summary)).toEqual(["Note two.", "Note one."]);
  });

  it("gives the Web's numbers and, beyond one answer, how many there really are", () => {
    const { report, web, store, markdown } = world(
      Array.from({ length: 70 }, (_, day) => ({
        decisions: [chosen(`Chosen ${day}`), waiting(`Waiting ${day}`)],
      })),
    );
    const { decisions, agentAutonomousDecisions } = report();
    const [waits, decided] = [web("pendingDecisions"), web("decidedDecisions")];
    expect([waits.total, decided.total]).toEqual([70, 70]);
    expect(decisions.total).toBe(140);
    expect(decisions.items).toHaveLength(20);
    expect(texts(decisions.items).slice(0, 4).sort()).toEqual(["Chosen 68", "Chosen 69", "Waiting 68", "Waiting 69"]);
    expect(agentAutonomousDecisions.pending).toBe(waits.total);
    // An export has no window.
    const file = store.exportReport({ ...PERIOD, format: "json" });
    if (file.outcome !== "report_export") throw new Error(file.outcome);
    expect(file.report.decisions.items.map(({ id }) => id).sort()).toEqual([...waits.ids, ...decided.ids].sort());
    expect(markdown()("決策").split("\n")).toHaveLength(140);
  });

  it("finds the decision of an old work behind many without one", () => {
    const { db, report, web } = world([{ decisions: [chosen("Old choice.")] }, {}]);
    const template = db.prepare("SELECT * FROM sessions WHERE title = 'Work 1'").get() as Record<string, unknown>;
    const add = copyRows(db, "sessions", template);
    db.exec("BEGIN");
    for (let index = 0; index < 2_100; index += 1) add({ id: `plain-${index}`, idempotency_key: `plain-${index}` });
    db.exec("COMMIT");
    expect(report().decisions).toMatchObject({ total: 1, items: [{ text: "Old choice." }] });
    expect(web("decidedDecisions").total).toBe(1);
  });

  it("leaves out the notes the server wrote, those of an older version or an import too", () => {
    const { store, db, sessions, report } = world([{ notes: ["Said by the Agent."] }, { notes: ["Older note."] }]);
    store.updateSessionTitle({ sessionId: sessions[0]!, title: "Renamed work" });
    const event = db.prepare("SELECT * FROM work_events WHERE summary = 'Older note.'").get() as Record<
      string,
      unknown
    >;
    db.prepare("UPDATE work_events SET origin = 'unverified' WHERE id = ?").run(event.id as string);
    copyRows(db, "work_events", { ...event, origin: "unverified" })({
      id: "older-server-note",
      summary: "開始時間取自開工記錄的保存時間（Agent 未回報 startedAt）。",
      details_json: '{"field":"startedAt","source":"server_observed"}',
    });
    const server = db.prepare("SELECT COUNT(*) AS n FROM work_events WHERE origin = 'server'").get() as { n: number };
    expect(server.n).toBeGreaterThan(0);
    expect(report().notes.items.map(({ summary }) => summary)).toEqual(["Older note.", "Said by the Agent."]);
  });

  it("leaves out what the server says of a handoff it imported", () => {
    const { store, owner, report } = world([{ notes: ["Said by the Agent."] }]);
    mkdirSync(join(owner.root, ".openspec/handoffs"), { recursive: true });
    writeFileSync(
      join(owner.root, ".openspec/handoffs/2026-01-02-fence.md"),
      "# Mend the fence\n\nStatus: complete\nRecorded date: 2026-01-02\n\n## Summary\nMended the fence.\n",
    );
    const batch = store.importHandoffs({
      projectRoot: owner.root,
      sourcePaths: [".openspec/handoffs/2026-01-02-fence.md"],
    });
    expect(batch).toMatchObject({ imported: [expect.anything()], failures: [] });
    expect(report().totals.sessions).toBe(2);
    expect(report().notes.items.map(({ summary }) => summary)).toEqual(["Said by the Agent."]);
  });
});
