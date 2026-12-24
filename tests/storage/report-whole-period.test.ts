import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { WorkReport } from "../../packages/core/src/index.js";
import {
  agentReportFrameLength,
  agentSourceWeight,
  toAgentReport,
  toAgentReportContext,
} from "../../packages/storage/src/report-agent-view.js";
import { WINDOW_REGISTRY } from "../../packages/storage/src/query/window-registry.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

const repositoryRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const DAY = { period: "day" as const, from: "2030-01-02", to: "2030-01-02", timeZone: "UTC" };
const resources: Array<{ store: WorkIntelligenceStore; root: string }> = [];

type Finalize = Omit<Parameters<WorkIntelligenceStore["finalizeSession"]>[0], "projectRoot" | "idempotencyKey">;

function setup() {
  const store = new WorkIntelligenceStore(":memory:");
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-report-period-"));
  resources.push({ store, root });
  const project = store.addProject("Apiary", root);
  store.updateProject(project.id, { status: "tracked" });
  let counter = 0;
  const finalize = (input: Partial<Finalize> = {}): string => {
    counter += 1;
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `period-${counter}`,
      title: `Session ${counter}`,
      summary: "Tended the hives.",
      verification: { status: "passed" },
      completedAt: "2030-01-02T12:00:00.000Z",
      ...input,
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session.");
    return saved.session.id;
  };
  const report = (options: object = {}): WorkReport => {
    const result = store.getReport({ ...DAY, ...options });
    if (result.outcome !== "report") throw new Error("Expected a report.");
    return result;
  };
  return { store, finalize, report };
}

/** `total` Sessions of one day; only the oldest failed, decided something and holds attached evidence. */
function periodWithOneOldOutlier(total: number) {
  const f = setup();
  const oldest = f.finalize({
    title: "Oldest",
    verification: { status: "failed" },
    completedAt: "2030-01-02T01:00:00.000Z",
    events: [{ type: "note", summary: "Chose the blue frame." }],
  });
  f.store.attachEvidence({ sessionId: oldest, kind: "test", reference: "ref-oldest", summary: "Smoke reading." });
  for (let index = 1; index < total; index += 1) f.finalize();
  return { ...f, oldest };
}

function toContextRisk(store: WorkIntelligenceStore, requestId: string, label: string) {
  const context = toAgentReportContext(store.getReportSynthesisContext({ requestId, limit: 1 }), 24_000);
  if (context.outcome !== "report_context" || !("report" in context)) throw new Error("Expected a context.");
  return context.report!.risks.find((risk) => risk.label === label);
}

function sessionsThatStartedEarlier(total: number) {
  const f = setup();
  for (let index = 0; index < total; index += 1) f.finalize({ startedAt: "2030-01-01T12:00:00.000Z" });
  return f;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date("2030-01-02T18:00:00.000Z"));
});

afterEach(() => {
  vi.useRealTimers();
  for (const { store, root } of resources.splice(0)) {
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("report over more Sessions than it lists", () => {
  it.each([201, 1001])(
    "counts the oldest of %i Sessions in totals, risks, decisions and evidence",
    (total) => {
      const { report, oldest } = periodWithOneOldOutlier(total);
      const result = report();
      expect(result.sessions).toHaveLength(200);
      expect(result.sessions.map((session) => session.id)).not.toContain(oldest);
      expect(result.totals.verification).toMatchObject({ failed: 1, passed: total - 1 });
      expect(result.risks.find((risk) => risk.label === "Verification 失敗")).toMatchObject({
        detail: "1 個 Session 回報 failed，請回到來源工作檢查驗證事件。",
        sourceSessionIds: [oldest],
      });
      const handoff = result.risks.find((risk) => risk.label === "Handoff snapshot 未保存")!;
      expect(handoff.detail.startsWith(`${total} 個 Session`)).toBe(true);
      expect(handoff.sourceSessionIds).toHaveLength(200);
      expect(handoff.sourceSessionCount).toBe(total);
      expect(result.decisions).toMatchObject([{ sessionId: oldest, summary: "Chose the blue frame." }]);
      expect(result).not.toHaveProperty("decisionCount");
      // One verification entry each, the oldest's event and its attached evidence.
      expect(result.evidencePageInfo.total).toBe(total + 2);
      const last = report({ evidencePageSize: 100, evidencePage: result.evidencePageInfo.total });
      expect(last.evidence.slice(-2).map((item) => [item.kind, item.sessionId])).toEqual([
        ["event", oldest],
        ["attached", oldest],
      ]);
      expect(report({ evidenceQuery: "blue frame" }).evidence).toMatchObject([{ sessionId: oldest, kind: "event" }]);
      expect(report({ evidenceKind: "attached" }).evidencePageInfo.total).toBe(1);
      const full = report({ includeAllEvidence: true });
      expect(full.evidenceTotal).toBe(total + 2);
      expect(full.evidence).toHaveLength(200);
    },
    60_000,
  );

  it("pages the period's evidence without a gap or a repeat, by kind and by text", () => {
    const { report, store, oldest } = periodWithOneOldOutlier(203);
    const walk = (filter: object) => {
      const first = report({ evidencePageSize: 7, ...filter });
      const items = Array.from({ length: first.evidencePageInfo.totalPages }, (_, page) =>
        report({ evidencePageSize: 7, evidencePage: page + 1, ...filter }),
      ).flatMap((page) => page.evidence);
      expect(items).toHaveLength(first.evidencePageInfo.total);
      return items.map((item) => `${item.sessionId}:${item.kind}`);
    };
    const sources = store.getReportSources({ ...DAY, limit: 100 });
    if (sources.outcome !== "report_sources") throw new Error("Expected sources.");
    const all = walk({});
    expect(new Set(all).size).toBe(205);
    expect(all.slice(0, 100)).toEqual(sources.sources.map((source) => `${source.session.id}:verification`));
    expect(all.slice(-2)).toEqual([`${oldest}:event`, `${oldest}:attached`]);
    expect(walk({ evidenceKind: "verification" })).toEqual(all.slice(0, 203));
    expect(walk({ evidenceQuery: "apiary" })).toEqual(all);
  });
});

describe("report totals in the Agent views and the Markdown export", () => {
  it("counts the Sessions a risk does not name, against the whole period", () => {
    const { store } = periodWithOneOldOutlier(201);
    const request = store.createReportSynthesisRequest({ period: "day", date: "2030-01-02", idempotencyKey: "risk" });
    if (request.outcome !== "report_synthesis_request") throw new Error("Expected a request.");
    expect(toContextRisk(store, request.request.id, "Handoff snapshot 未保存")).toMatchObject({
      sourceSessionIdsOmittedCount: 193,
    });
    const exported = store.exportReport({ ...DAY, format: "markdown" });
    const content = exported.outcome === "report_export" ? exported.content : "";
    expect(content).toContain("沒有可追溯的 raw handoff snapshot。（來源 Session：201）");
    expect(content).toContain("來源證據：顯示 200／共 203。");
  }, 30_000);

  it("keeps the spanning totals in the Agent's report", () => {
    const { store } = sessionsThatStartedEarlier(21);
    const sources = store.getReportSources({
      ...DAY,
      budget: {
        capacity: 24_000,
        frame: (frame) => agentReportFrameLength(frame.report, 24_000),
        weigh: agentSourceWeight,
      },
    });
    if (sources.outcome !== "report_sources") throw new Error("Expected report sources.");
    expect(toAgentReport(sources, 24_000)).toMatchObject({ spanning: { totals: { startedEarlier: 21 } } });
  });
});

describe("report lists cut at their limit say how many there are", () => {
  it.each([8, 9])("decisions, %i events", (total) => {
    const { finalize, report } = setup();
    finalize({ events: Array.from({ length: total }, (_, i) => ({ type: "note" as const, summary: `note ${i}` })) });
    const result = report();
    expect(result.decisions).toHaveLength(8);
    expect(result.decisionCount).toBe(total > 8 ? total : undefined);
  });

  it("decisions of a period longer than the list", () => {
    const { finalize, report } = setup();
    for (let index = 0; index < 201; index += 1) finalize({ events: [{ type: "note", summary: `note ${index}` }] });
    expect(report()).toMatchObject({ decisionCount: 201 });
  }, 30_000);

  it.each([10, 11])("completed work, %i Sessions", (total) => {
    const { finalize, report } = setup();
    for (let index = 0; index < total; index += 1) finalize();
    const result = report();
    expect(result.completedWork).toHaveLength(10);
    expect(result.totals.sessions).toBe(total);
  });

  it.each([20, 21, 201])(
    "Sessions that started earlier, %i of them",
    (total) => {
      const result = sessionsThatStartedEarlier(total).report();
      expect(result.spanning.startedEarlier).toHaveLength(20);
      expect(result.spanning.totals).toEqual(
        total > 20 ? { startedEarlier: total, continuedLater: 0, updatedInPeriod: 0 } : undefined,
      );
    },
    30_000,
  );

  it.each([20, 21])("Sessions that continued later, %i of them", (total) => {
    const { finalize, report } = setup();
    for (let index = 0; index < total; index += 1)
      finalize({ startedAt: "2030-01-02T01:00:00.000Z", completedAt: "2030-01-05T12:00:00.000Z" });
    const result = report();
    expect(result.spanning.continuedLater).toHaveLength(20);
    expect(result.spanning.totals).toEqual(
      total > 20 ? { startedEarlier: 0, continuedLater: total, updatedInPeriod: 0 } : undefined,
    );
  });

  it.each([20, 21])("earlier Sessions changed in the period, %i of them", (total) => {
    const { store, finalize, report } = setup();
    for (let index = 0; index < total; index += 1) {
      const id = finalize({ completedAt: "2029-12-20T12:00:00.000Z" });
      vi.setSystemTime(new Date("2030-01-02T18:05:00.000Z"));
      store.updateSessionVerification(id, { status: "failed" }, "web");
      vi.setSystemTime(new Date("2030-01-02T18:00:00.000Z"));
    }
    const result = report();
    expect(result.spanning.updatedInPeriod).toHaveLength(20);
    expect(result.spanning.totals).toEqual(
      total > 20 ? { startedEarlier: 0, continuedLater: 0, updatedInPeriod: total } : undefined,
    );
  });

  it.each([20, 21])("unconfirmed Agent decisions, %i of them", (total) => {
    const { finalize, report } = setup();
    for (let index = 0; index < total; index += 1)
      finalize({
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [{ text: `choice ${index}`, origin: "agent_autonomous" }],
          verification: [],
          nextSteps: [],
        },
      });
    const { agentAutonomousDecisions } = report();
    expect(agentAutonomousDecisions.pendingItems).toHaveLength(20);
    expect(agentAutonomousDecisions.pending).toBe(total);
  });

  it("says each total in the Markdown export", () => {
    const { store, finalize } = setup();
    for (let index = 0; index < 21; index += 1)
      finalize({ startedAt: "2030-01-01T12:00:00.000Z", events: [{ type: "note", summary: `note ${index}` }] });
    const exported = store.exportReport({ ...DAY, format: "markdown" });
    const content = exported.outcome === "report_export" ? exported.content : "";
    expect(content).toContain("- 另有 13 筆未列出");
    expect(content).toContain("- 另有 1 筆未列出");
  });
});

describe("report read limits are registered", () => {
  const files = ["report-service.ts", "report-whole-period.ts", "report-source-evidence.ts", "report-builder.ts"];
  // Cuts that page or batch a list whose total is returned, or shorten one text; none drops rows from a count.
  const PAGING = [
    "matching.slice(from, from + pageInfo.pageSize)",
    "ids.slice(start, start + EVIDENCE_SEARCH_BATCH_LIMIT)",
    "read(ids).slice(skipped, skipped + pageInfo.pageSize)",
    "found.slice(skip, skip + size)",
    "attached.slice(attachedFrom, Math.max(0, to - ofSessions) - attachedFrom)",
    "session.changedFiles.slice(0, 3)",
    ".slice(0, 60)",
  ];
  const registered = WINDOW_REGISTRY.filter((entry) => entry.id.startsWith("report.")).map((entry) => entry.constant);

  it.each(files)("%s cuts nothing by an unregistered slice or LIMIT", (file) => {
    const source = readFileSync(join(repositoryRoot, "packages", "storage", "src", file), "utf8");
    // Risks and the spanning list name the first `listed` Sessions, which the report binds to a registered limit.
    const names = [...registered, ".slice(0, listed)"];
    const unknown = source.split("\n").filter((line) => {
      if (!/\.slice\(|\bLIMIT\b|\blimit: (?!number)/.test(line)) return false;
      if (PAGING.some((paging) => line.includes(paging)) || names.some((name) => line.includes(name))) return false;
      // The bound parameter of the decisions read, whose caller passes its registered limit.
      return line.trim() !== "LIMIT ?`,";
    });
    expect(unknown).toEqual([]);
  });
});
