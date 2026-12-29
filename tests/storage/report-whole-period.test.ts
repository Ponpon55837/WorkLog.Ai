// A report lists the newest 200 Sessions of its period; every number it gives counts all of them (#659).
import { describe, expect, it } from "vitest";
import type { WorkReport } from "../../packages/core/src/index.js";
import {
  agentContextFrameLength,
  agentSourceWeight,
  toAgentReportContext,
} from "../../packages/storage/src/report-agent-view.js";
import { copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

type Status = "passed" | "gaps" | "failed" | "not_run" | "not_supplied";

const DAY = { language: "zh-TW", period: "day", from: "2030-01-02", to: "2030-01-02" } as const;
const VERIFICATION: Record<Status, string | null> = {
  passed: JSON.stringify({ status: "passed" }),
  gaps: JSON.stringify({ status: "passed", gaps: ["Not covered."] }),
  failed: JSON.stringify({ status: "failed" }),
  not_run: JSON.stringify({ status: "not_run" }),
  not_supplied: null,
};
const RISK_LABELS: Record<string, string> = {
  not_supplied: "Verification 尚未回報",
  not_run: "Verification 明確標示未執行",
  failed: "Verification 失敗",
  gaps: "Verification 部分驗證",
  no_handoff: "Handoff snapshot 未保存",
  no_files: "變更檔案 metadata 未提供",
};

interface Seeded {
  id: string;
  project: string;
  status: Status;
  handoff: boolean;
  files: number;
  startedEarlier: boolean;
}

/** `total` finished Sessions on 2030-01-02, newest last, over two projects. */
function seed(f: Fixture, total: number, of: (index: number) => Omit<Seeded, "id" | "project">): Seeded[] {
  const projects = [f.project("first"), f.project("second")];
  const copies = projects.map((project, index) => {
    f.finalize(project, `template-${index}`, { completedAt: "2029-06-01T00:00:00.000Z", files: [] });
    const row = f.db.prepare("SELECT * FROM sessions WHERE project_id = ?").get(project.id);
    return copyRows(f.db, "sessions", row as Record<string, unknown>);
  });
  const addSnapshot = f.db.prepare(
    `INSERT INTO raw_snapshots (id, session_id, project_id, kind, content, captured_at) VALUES (?, ?, ?, 'handoff', 'Handoff.', ?)`,
  );
  f.db.exec("BEGIN");
  const seeded = Array.from({ length: total }, (_, index): Seeded => {
    const at = new Date(Date.UTC(2030, 0, 2) + index * 60_000).toISOString();
    const session = { id: `s-${index}`, project: projects[index % 5 === 0 ? 1 : 0]!.id, ...of(index) };
    copies[index % 5 === 0 ? 1 : 0]!({
      id: session.id,
      idempotency_key: session.id,
      title: `Session ${index}`,
      completed_at: at,
      created_at: at,
      updated_at: at,
      started_at: session.startedEarlier ? "2030-01-01T20:00:00.000Z" : at,
      verification_json: VERIFICATION[session.status],
      changed_files_json: JSON.stringify(Array.from({ length: session.files }, (_, file) => `src/${index}-${file}.ts`)),
    });
    if (session.handoff) addSnapshot.run(`h-${index}`, session.id, session.project, at);
    return session;
  });
  f.db.exec("COMMIT");
  return seeded;
}

function reportOf(f: Fixture): WorkReport {
  const report = f.store.getReport(DAY);
  if (report.outcome !== "report") throw new Error(report.outcome);
  return report;
}

/** What each risk must count, Session by Session. */
function expectedRisks(sessions: readonly Seeded[]): Record<string, string[]> {
  const ids = (holds: (session: Seeded) => boolean) => sessions.filter(holds).map(({ id }) => id);
  return {
    [RISK_LABELS.not_supplied!]: ids(({ status }) => status === "not_supplied"),
    [RISK_LABELS.not_run!]: ids(({ status }) => status === "not_run"),
    [RISK_LABELS.failed!]: ids(({ status }) => status === "failed"),
    [RISK_LABELS.gaps!]: ids(({ status }) => status === "gaps"),
    [RISK_LABELS.no_handoff!]: ids(({ handoff }) => !handoff),
    [RISK_LABELS.no_files!]: ids(({ files }) => files === 0),
  };
}

describe("a report of more Sessions than it lists", () => {
  it("counts 201 in its risks, its sources and its text where 201 Sessions have no handoff", () => {
    const f = fixture();
    seed(f, 201, () => ({ status: "not_supplied", handoff: false, files: 0, startedEarlier: false }));
    const report = reportOf(f);
    expect(report.sessions).toHaveLength(200);
    expect(report.totals.sessions).toBe(201);
    for (const label of [RISK_LABELS.not_supplied, RISK_LABELS.no_handoff, RISK_LABELS.no_files]) {
      const risk = report.risks.find((item) => item.label === label)!;
      expect(risk.sourceSessionCount).toBe(201);
      expect(risk.sourceSessionIds).toHaveLength(200);
      expect(risk.detail).toMatch(/^201 個 Session/);
    }
    expect(report.projects.map((project) => project.sessionCount).sort((a, b) => a - b)).toEqual([41, 160]);

    const exported = f.store.exportReport({ ...DAY, format: "markdown" });
    if (exported.outcome !== "report_export") throw new Error(exported.outcome);
    expect(exported.content).toContain("201 個 Session 沒有可追溯的 raw handoff snapshot。（來源 Session：201）");
    expect(exported.content).toMatch(/\| Repro first \| 160 \| \d+ \|\n/);
    expect(exported.report.sessions).toHaveLength(201);
    expect(exported.report.sourceSessionIds).toHaveLength(201);
  });

  it("gives every derived number what a count over all of the period's Sessions gives", () => {
    const statuses: Status[] = ["passed", "gaps", "failed", "not_run", "not_supplied"];
    for (const total of [0, 1, 200, 201, 430]) {
      const f = fixture();
      const seeded = seed(f, total, (index) => ({
        status: statuses[(index * 7 + (index >> 3)) % 5]!,
        handoff: index % 3 === 0,
        files: index % 4 === 0 ? 0 : index % 6,
        // Only among the oldest, which a longer period does not list.
        startedEarlier: index % 40 === 0,
      }));
      const report = reportOf(f);
      const listed = new Set(report.sessions.map(({ id }) => id));
      const counted = Object.fromEntries(
        report.risks
          .filter(({ kind }) => kind !== "hotspot")
          .map((risk) => [risk.label, { count: risk.sourceSessionCount, ids: [...risk.sourceSessionIds].sort() }]),
      );
      const expected = Object.fromEntries(
        Object.entries(expectedRisks(seeded))
          .filter(([, ids]) => ids.length > 0)
          .map(([label, ids]) => [label, { count: ids.length, ids: ids.filter((id) => listed.has(id)).sort() }]),
      );
      expect(counted, `${total} Sessions`).toEqual(expected);
      for (const project of report.projects)
        expect(project.sessionCount).toBe(seeded.filter((session) => session.project === project.projectId).length);
      expect(report.spanning.startedEarlier.map(({ id }) => id)).toEqual(
        seeded
          .filter((session) => session.startedEarlier)
          .map(({ id }) => id)
          .reverse(),
      );
    }
  });

  it("counts damaged stored values as the readers of the listed Sessions see them, listed or not", () => {
    const files = [
      "[1,null]",
      '[1,"a.ts",null]',
      '["a.ts"]',
      "[]",
      '{"a":"b"}',
      "null",
      '"a.ts"',
      "{bad",
      '[["a.ts"]]',
    ];
    const verifications = [
      ...[null, "false", "0", '""', "{bad", "[]", '{"status":"odd"}', '{"status":1}', '{"status":"in_progres"}'],
      ...['"gap"', '{"a":1}', "[]", '["gap"]', "null", "1"].map((gaps) => `{"status":"passed","gaps":${gaps}}`),
    ];
    for (const total of [files.length * verifications.length, 200 + files.length * verifications.length]) {
      const f = fixture();
      seed(f, total, () => ({ status: "passed", handoff: true, files: 1, startedEarlier: false }));
      // The oldest are the damaged ones, so the longer period lists none of them.
      const damage = f.db.prepare("UPDATE sessions SET changed_files_json = ?, verification_json = ? WHERE id = ?");
      for (const [row, file] of files.entries())
        for (const [column, verification] of verifications.entries())
          damage.run(file, verification, `s-${row * verifications.length + column}`);
      const counts = Object.fromEntries(
        reportOf(f)
          .risks.filter(({ kind }) => kind !== "hotspot")
          .map((risk) => [risk.label, [risk.sourceSessionCount, risk.sourceSessionIds.length]]),
      );
      const listed = (count: number) => (total > 200 ? 0 : count);
      const [noFiles, notSupplied, gaps] = [7 * verifications.length, 9 * files.length, files.length];
      expect(counts, `${total} Sessions`).toEqual({
        [RISK_LABELS.no_files!]: [noFiles, listed(noFiles)],
        [RISK_LABELS.not_supplied!]: [notSupplied, listed(notSupplied)],
        [RISK_LABELS.gaps!]: [gaps, listed(gaps)],
      });
    }
  });

  it("tells an Agent how many of the 201 sources of a risk and a project its short list leaves out", () => {
    const f = fixture();
    seed(f, 201, () => ({ status: "passed", handoff: false, files: 1, startedEarlier: false }));
    const requested = f.store.requestReportSynthesis({ period: "day", date: DAY.from, idempotencyKey: "whole" });
    if (requested.outcome !== "report_synthesis_request") throw new Error(requested.outcome);
    const context = f.store.getReportSynthesisContext({
      requestId: requested.request.id,
      budget: {
        capacity: 24_000,
        frame: (frame) => agentContextFrameLength(frame, 24_000, f.store.sessionSources()),
        weigh: agentSourceWeight,
      },
    });
    const answer = toAgentReportContext(context, 24_000, f.store.sessionSources());
    if (answer.outcome !== "report_context") throw new Error(answer.outcome);
    for (const { sourceSessionIds, sourceSessionIdsOmittedCount, sourceSessionCount } of answer.report!.risks)
      expect(sourceSessionIds.length + sourceSessionIdsOmittedCount!).toBe(sourceSessionCount);
    for (const { sourceSessionIds, sourceSessionIdsOmittedCount, sessionCount } of answer.report!.projects)
      expect(sourceSessionIds.length + sourceSessionIdsOmittedCount!).toBe(sessionCount);
    expect(answer.report!.risks[0]).toMatchObject({ sourceSessionCount: 201, sourceSessionIdsOmittedCount: 193 });
  });
});
