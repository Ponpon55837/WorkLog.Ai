import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { EMPTY_REPORT_LISTS } from "../helpers/report-page.js";
import { createStoreHarness } from "../helpers/store-harness.js";
import { useReportsStore } from "../../../apps/web/src/stores/reports.js";
import { t } from "../../../apps/web/src/i18n/index.js";
import { viewerTimeZone } from "../../../apps/web/src/utils/time-zone.js";
import { webSourceText } from "../../helpers/web-source-text.js";
import { formatDate } from "../../../apps/web/src/utils/format";
import { eventually } from "../../helpers/eventually.js";

const mocks = vi.hoisted(() => ({ showToast: vi.fn(), confirmAction: vi.fn(async () => true) }));
vi.mock("../../../apps/web/src/composables/useToast", () => ({ useToast: () => ({ showToast: mocks.showToast }) }));
vi.mock("../../../apps/web/src/composables/useConfirm", () => ({ confirmAction: mocks.confirmAction }));

let harness: ReturnType<typeof createStoreHarness>;
let requestStatus: string;
let exportStatus: "success" | "skipped";
let summaryRows: Array<Record<string, unknown>>;
let requestRows: () => Array<Record<string, unknown>>;
let stateSummary: () => Record<string, unknown> | undefined;
let stateOthers: Array<Record<string, unknown>>;

const VIEWER_KEY = "c1:viewer";
const EVIDENCE = "/api/reports/lists/evidence";

const report = {
  outcome: "report",
  ...EMPTY_REPORT_LISTS,
  period: "week",
  range: { from: "2026-09-21", to: "2026-09-27" },
  totals: {
    sessions: 2,
    events: 3,
    changedFiles: 4,
    changedFilesOversizedSessions: 2,
    passedWithGaps: 0,
    verification: { passed: 1, failed: 0, in_progress: 0, not_run: 1, not_supplied: 0 },
  },
  comparison: {
    sessions: { current: 2, previous: 1, difference: 1, percent: 100 },
    events: { current: 3, previous: 2, difference: 1, percent: 50 },
    changedFiles: { current: 4, previous: 3, difference: 1, percent: 33 },
  },
};

/** One Session with one piece of evidence, whose reference is the text searched for. */
const evidencePage = (url: URL) => ({
  outcome: "report_list",
  list: "evidence",
  items: [
    {
      session: { id: "session-1", title: "Session", changedFiles: [] },
      evidence: [{ kind: "event", reference: url.searchParams.get("evidenceQuery") ?? "all" }],
    },
  ],
  total: 1,
  completeness: { state: "complete" },
});

const synthesisRequest = () => ({
  id: "request-1",
  status: requestStatus,
  period: "week",
  range: { from: "2026-09-21", to: "2026-09-27" },
  timeZone: viewerTimeZone(),
  sourceSessionIds: ["session-1"],
});

const MADE = "2030-01-01T00:00:00.000Z";
function reportResponder({ url, method }: StoreRequest): unknown {
  if (url.pathname === "/api/reports" && method === "GET") {
    const from = url.searchParams.get("from");
    const to = url.searchParams.get("to");
    return { ...report, range: from && to ? { from, to } : report.range };
  }
  if (url.pathname === EVIDENCE) return evidencePage(url);
  if (url.pathname === "/api/sessions") {
    const page = Number(url.searchParams.get("page") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 10);
    return {
      items: [{ id: "session-1", title: "Session" }],
      pageInfo: {
        page,
        pageSize,
        total: 1,
        totalPages: 1,
        from: 1,
        to: 1,
        hasPrevious: page > 1,
        hasNext: false,
      },
    };
  }
  if (url.pathname === "/api/reports/synthesis-state" && method === "GET") {
    const request = requestRows()[0];
    const summary = stateSummary();
    return {
      outcome: "report_synthesis_state",
      calendarKey: VIEWER_KEY,
      ...(summary ? { summary } : {}),
      ...(request ? { request } : {}),
      otherSummaries: stateOthers,
    };
  }
  if (url.pathname === "/api/reports/summaries" && method === "GET") {
    return {
      outcome: "report_summaries",
      summaries: summaryRows,
    };
  }
  if (url.pathname === "/api/reports/synthesis-requests" && method === "POST") {
    return { outcome: "report_synthesis_request", request: synthesisRequest(), duplicate: false };
  }
  if (url.pathname.endsWith("/retry")) {
    requestStatus = "processing";
    return { outcome: "report_synthesis_request_retried", request: synthesisRequest() };
  }
  if (url.pathname.endsWith("/cancel")) {
    requestStatus = "cancelled";
    return { outcome: "report_synthesis_request_cancelled", request: synthesisRequest() };
  }
  if (url.pathname === "/api/reports/summaries/old" && method === "DELETE") {
    const stored = summaryRows.some((row) => row.id === "old");
    return { outcome: stored ? "report_summary_deleted" : "not_found", summaryId: "old" };
  }
  if (url.pathname === "/api/reports/export") {
    return exportStatus === "success"
      ? { outcome: "report_export", filename: "report.md", contentType: "text/markdown", content: "# Report" }
      : { outcome: "skipped", reason: "報告無法匯出。" };
  }
  return {};
}

beforeEach(() => {
  summaryRows = [
    {
      id: "current",
      title: "Current",
      createdAt: MADE,
      isCurrent: true,
      timeZone: viewerTimeZone(),
      calendarKey: VIEWER_KEY,
    },
    {
      id: "old",
      title: "Older",
      createdAt: MADE,
      isCurrent: false,
      timeZone: viewerTimeZone(),
      calendarKey: VIEWER_KEY,
    },
  ];
  requestRows = () => [synthesisRequest()];
  stateSummary = () => summaryRows.find((row) => row.isCurrent && row.calendarKey === VIEWER_KEY);
  stateOthers = [];
  requestStatus = "failed";
  exportStatus = "success";
  harness = createStoreHarness(reportResponder);
  mocks.showToast.mockClear();
  mocks.confirmAction.mockReset().mockResolvedValue(true);
});

afterEach(async () => {
  await harness.cleanup();
  vi.restoreAllMocks();
});

describe("reports store", () => {
  it("blocks creation before synthesis status loads and after a read failure", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    harness.setResponder(async (request) => {
      if (
        ["/api/reports/summaries", "/api/reports/synthesis-state"].includes(request.url.pathname) &&
        request.method === "GET"
      )
        await gate;
      return reportResponder(request);
    });
    const store = useReportsStore();
    store.loadReport();
    await eventually(() => expect(store.report).not.toBeNull());
    expect(store.reportSynthesisLoaded).toBe(false);
    await store.createReportSynthesisRequest();
    expect(harness.count("/api/reports/synthesis-requests", "POST")).toBe(0);
    release();
    await eventually(() => expect(store.reportSynthesisLoaded).toBe(true));
    harness.setResponder((request) =>
      request.url.pathname === "/api/reports/synthesis-state" && request.method === "GET"
        ? new Response(JSON.stringify({ error: "Fictional unavailable status" }), {
            status: 503,
            headers: { "Content-Type": "application/json" },
          })
        : reportResponder(request),
    );
    await store.loadReportSynthesis();
    expect(store.reportSynthesisError).not.toBe("");
    await store.createReportSynthesisRequest();
    expect(harness.count("/api/reports/synthesis-requests", "POST")).toBe(0);
  });

  it("keys report, evidence, and source Session queries by their complete scopes", async () => {
    const store = useReportsStore();
    store.reportDate = "2026-09-24";
    store.loadReport();
    await eventually(() => expect(harness.count("/api/reports")).toBe(1));
    await eventually(() => expect(harness.count("/api/sessions")).toBe(1));

    store.reportProjectId = "project-1";
    store.loadReport();
    await eventually(() => expect(harness.count("/api/reports")).toBe(2));
    const projectReport = harness.calls.filter(({ url }) => url.pathname === "/api/reports")[1];
    expect(projectReport?.url.searchParams.get("period")).toBe("week");
    expect(projectReport?.url.searchParams.get("date")).toBe("2026-09-24");
    expect(projectReport?.url.searchParams.get("projectId")).toBe("project-1");

    store.reportPeriod = "custom";
    store.reportRange = { from: "2026-09-01", to: "2026-09-07" };
    store.loadReport();
    await eventually(() => expect(harness.count("/api/reports")).toBe(3));
    const customReport = harness.calls.filter(({ url }) => url.pathname === "/api/reports")[2];
    expect(customReport?.url.searchParams.get("from")).toBe("2026-09-01");
    expect(customReport?.url.searchParams.get("to")).toBe("2026-09-07");
    expect(customReport?.url.searchParams.get("projectId")).toBe("project-1");
    await eventually(() => expect(harness.count("/api/reports/synthesis-state")).toBe(3));
    const synthesisRequest = harness.calls
      .filter(({ url, method }) => url.pathname === "/api/reports/synthesis-state" && method === "GET")
      .at(-1);
    expect(synthesisRequest?.url.searchParams.get("timeZone")).toBe(viewerTimeZone());
    expect(synthesisRequest?.url.searchParams.get("period")).toBe("custom");
    expect(synthesisRequest?.url.searchParams.get("from")).toBe("2026-09-01");
    expect(synthesisRequest?.url.searchParams.get("to")).toBe("2026-09-07");
    expect(synthesisRequest?.url.searchParams.get("projectId")).toBe("project-1");

    store.reportEvidenceKind = "event";
    store.reportEvidenceQuery = " build ";
    store.applyEvidenceQuery();
    await eventually(() => expect(harness.count(EVIDENCE)).toBe(1));
    const evidenceRequest = harness.calls.find(({ url }) => url.pathname === EVIDENCE);
    expect(evidenceRequest?.url.searchParams.get("from")).toBe("2026-09-01");
    expect(evidenceRequest?.url.searchParams.get("to")).toBe("2026-09-07");
    expect(evidenceRequest?.url.searchParams.get("projectId")).toBe("project-1");
    expect(evidenceRequest?.url.searchParams.get("evidenceKind")).toBe("event");
    expect(evidenceRequest?.url.searchParams.get("evidenceQuery")).toBe("build");
    expect(harness.count("/api/reports")).toBe(3);

    store.reportSessionRows = 100;
    await eventually(() => expect(harness.count("/api/sessions")).toBeGreaterThan(2));
    const sourceSessions = harness.calls.filter(({ url }) => url.pathname === "/api/sessions").at(-1);
    expect(sourceSessions?.url.searchParams.get("from")).toBe("2026-09-01");
    expect(sourceSessions?.url.searchParams.get("to")).toBe("2026-09-07");
    expect(sourceSessions?.url.searchParams.get("projectId")).toBe("project-1");
    expect(sourceSessions?.url.searchParams.get("page")).toBe("1");
    expect(sourceSessions?.url.searchParams.get("pageSize")).toBe("100");
  });

  it("loads report, source sessions, evidence, and synthesis history and invalidates after mutations", async () => {
    const store = useReportsStore();
    store.loadReport();
    await eventually(() => expect(store.report?.range).toEqual(report.range));
    await eventually(() => expect(store.reportSessionItems).toHaveLength(1));
    await eventually(() => expect(store.reportSynthesisRequest?.id).toBe("request-1"));
    expect(store.report?.range).toEqual(report.range);
    expect(store.reportComparisons).toHaveLength(3);
    expect(store.reportComparisons[2]?.foot).toBe(t("common.notTheSameAsGitOversized", { count: 2 }));
    expect(store.reportSessionItems).toHaveLength(1);
    expect(store.reportSynthesisRequest?.id).toBe("request-1");
    expect(store.reportSynthesisCanRetry).toBe(true);
    expect(store.reportSynthesisSummary?.id).toBe("current");

    expect(harness.count(EVIDENCE)).toBe(0);
    store.setReportEvidenceActive(true);
    await eventually(() => expect(store.reportLists.evidence.total).toBe(1));
    expect(harness.count("/api/reports")).toBe(1);
    await store.loadReportSynthesis();
    await store.refreshReportSynthesis();
    store.selectReportSynthesisVersion({ id: "old", title: "Older", createdAt: MADE, isCurrent: false } as never);
    expect(store.reportSynthesisSummary?.id).toBe("old");

    await store.createReportSynthesisRequest();
    expect(harness.count("/api/reports/synthesis-requests", "POST")).toBe(1);
    await eventually(() => expect(harness.count("/api/reports/synthesis-state")).toBeGreaterThan(1));
    await store.retryReportSynthesisRequest();
    expect(store.reportSynthesisCanRetry).toBe(false);
    expect(store.reportSynthesisIsActive).toBe(true);
    await store.cancelReportSynthesisRequest();
    expect(store.reportSynthesisCanRetry).toBe(true);
    expect(mocks.confirmAction).toHaveBeenCalledOnce();

    // Any version can be removed after a confirmation; the current one is named as such.
    mocks.confirmAction.mockResolvedValueOnce(false);
    await store.deleteReportSynthesisVersion({
      id: "current",
      title: "Current",
      createdAt: MADE,
      isCurrent: true,
    } as never);
    expect(harness.count("/api/reports/summaries/current", "DELETE")).toBe(0);
    expect(mocks.confirmAction).toHaveBeenLastCalledWith(
      expect.objectContaining({
        message: t("reports.removeCurrentVersionMessage", {
          title: t("recordMark.at", { name: "Current", time: formatDate(MADE) }),
        }),
        danger: true,
      }),
    );
    await store.deleteReportSynthesisVersion({
      id: "current",
      title: "Current",
      createdAt: MADE,
      isCurrent: true,
    } as never);
    expect(harness.count("/api/reports/summaries/current", "DELETE")).toBe(1);
    await store.deleteReportSynthesisVersion({ id: "old", title: "Older", createdAt: MADE, isCurrent: false } as never);
    expect(harness.count("/api/reports/summaries/old", "DELETE")).toBe(1);
  });

  it("drops a version from the list that another window has removed already", async () => {
    const store = useReportsStore();
    store.loadReport();
    await eventually(() => expect(store.reportSynthesisHistory).toHaveLength(2));
    summaryRows = summaryRows.filter((row) => row.id !== "old");
    await store.deleteReportSynthesisVersion({ id: "old", title: "Older", createdAt: MADE, isCurrent: false } as never);
    expect(store.reportSynthesisError).toBe(t("reports.thisReportVersionCannotBe"));
    await eventually(() => expect(store.reportSynthesisHistory).toHaveLength(1));
  });

  it("shows the server's not-recorded version when the viewer's group has none, and offers its failed request", async () => {
    summaryRows = [{ id: "legacy", title: "Legacy", isCurrent: true }];
    stateSummary = () => summaryRows[0];
    requestRows = () => [{ ...synthesisRequest(), id: "request-legacy", timeZone: undefined, status: "failed" }];
    const store = useReportsStore();
    store.loadReport();
    await eventually(() => expect(store.reportSynthesisHistory).toHaveLength(1));
    expect(store.reportSynthesisSummary?.id).toBe("legacy");
    expect(store.reportSynthesisForeignZone).toBe("");
    await eventually(() => expect(store.reportSynthesisRequest?.id).toBe("request-legacy"));
  });

  it("offers another calendar's current version when the viewer's group has none (C2 must-fix 4)", async () => {
    const elsewhere = viewerTimeZone() === "Asia/Taipei" ? "UTC" : "Asia/Taipei";
    const other = {
      id: "elsewhere",
      title: "Elsewhere",
      isCurrent: true,
      timeZone: elsewhere,
      calendarKey: "c1:other",
    };
    summaryRows = [other];
    stateOthers = [other];
    requestRows = () => [];
    const store = useReportsStore();
    store.loadReport();
    await eventually(() => expect(store.reportSynthesisHistory).toHaveLength(1));
    expect(store.reportSynthesisSummary).toBeNull();
    expect(store.reportSynthesisRequest).toBeNull();
    expect(store.reportSynthesisOtherZoneSummary?.id).toBe("elsewhere");
    store.selectReportSynthesisVersion(store.reportSynthesisOtherZoneSummary!);
    expect(store.reportSynthesisSummary?.id).toBe("elsewhere");
    expect(store.reportSynthesisForeignZone).toBe(elsewhere);
  });

  it("shows the server's head of the viewer's group, whatever zone label it or a replaced version carries (F1, P2)", async () => {
    const otherLabel = viewerTimeZone() === "Europe/Paris" ? "Europe/Berlin" : "Europe/Paris";
    summaryRows = [
      { id: "new", title: "New", isCurrent: true, timeZone: otherLabel, calendarKey: VIEWER_KEY },
      { id: "old", title: "Old", isCurrent: false, timeZone: viewerTimeZone(), calendarKey: VIEWER_KEY },
    ];
    const store = useReportsStore();
    store.loadReport();
    await eventually(() => expect(store.reportSynthesisSummary?.id).toBe("new"));
    expect(store.reportSynthesisForeignZone).toBe("");
    expect(store.reportSynthesisOtherZoneSummary).toBeNull();
  });

  it("shows the server's head when the versions page does not hold it (F1, a head older than 20 versions)", async () => {
    summaryRows = Array.from({ length: 20 }, (_, index) => ({
      id: `elsewhere-${index}`,
      title: "Elsewhere",
      isCurrent: index === 0,
      timeZone: "Asia/Taipei",
      calendarKey: "c1:other",
    }));
    stateSummary = () => ({ id: "head", title: "Head", isCurrent: true, timeZone: "UTC", calendarKey: VIEWER_KEY });
    const store = useReportsStore();
    store.loadReport();
    await eventually(() => expect(store.reportSynthesisSummary?.id).toBe("head"));
    expect(store.reportSynthesisForeignZone).toBe("");
  });

  it("compares no zone label to choose a version or a request", () => {
    const sources = webSourceText(["stores/reports.ts", "components/domain/SynthesisCard.vue"]);
    expect(Object.keys(sources)).toHaveLength(2);
    for (const source of Object.values(sources)) {
      expect(source).not.toMatch(/timeZone\s*[!=]==|[!=]==\s*viewerTimeZone\(\)/);
    }
  });

  it("exports the selected report and presents an API-level skipped response", async () => {
    const anchor = { href: "", download: "", style: { display: "" }, click: vi.fn(), remove: vi.fn() };
    vi.stubGlobal("document", { body: { append: vi.fn() }, createElement: vi.fn(() => anchor) });
    vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:report");
    vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    const store = useReportsStore();
    store.loadReport();
    await eventually(() => expect(store.report).not.toBeNull());
    await store.exportReport("markdown");
    expect(anchor.download).toBe("report.md");
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(store.reportExportLoading).toBeNull();
    expect(mocks.showToast).toHaveBeenCalledWith(t("reports.downloadedTheReport", { format: "Markdown" }));

    exportStatus = "skipped";
    await store.exportReport("json");
    expect(mocks.showToast).toHaveBeenCalledWith("報告無法匯出。");
  });

  it("does not run export without a report and respects declined cancellation confirmations", async () => {
    const empty = useReportsStore();
    await empty.exportReport("json");
    expect(mocks.showToast).toHaveBeenCalledWith(t("reports.loadAReportBeforeExporting"));
    empty.loadReport();
    await eventually(() => expect(empty.report).not.toBeNull());

    requestStatus = "pending";
    await empty.loadReportSynthesis();
    mocks.confirmAction.mockResolvedValueOnce(false);
    await empty.cancelReportSynthesisRequest();
    expect(harness.count("/api/reports/synthesis-requests/request-1/cancel", "POST")).toBe(0);
  });
});

describe("the evidence filter a report export carries", () => {
  const filterOf = (path: string) => {
    const url = harness.calls.filter((call) => call.url.pathname === path).at(-1)?.url;
    return { kind: url?.searchParams.get("evidenceKind"), query: url?.searchParams.get("evidenceQuery") };
  };

  async function loaded() {
    const store = useReportsStore();
    store.loadReport();
    await eventually(() => expect(store.report).not.toBeNull());
    return store;
  }

  it.each([
    ["no filter", "", "", { kind: null, query: null }],
    ["a keyword", "", "build", { kind: null, query: "build" }],
    ["a kind", "event", "", { kind: "event", query: null }],
  ] as const)("is the list's own with %s, in the preview and the download", async (_name, kind, query, expected) => {
    const store = await loaded();
    store.reportEvidenceKind = kind;
    store.reportEvidenceQuery = query;
    store.setReportEvidenceActive(true);
    store.applyEvidenceQuery();
    await eventually(() => expect(store.reportLists.evidence.loaded).toBe(true));
    expect(filterOf(EVIDENCE)).toEqual(expected);

    await store.prepareMarkdown();
    expect(filterOf("/api/reports/export")).toEqual(expected);
    exportStatus = "skipped";
    await store.exportReport("json");
    expect(filterOf("/api/reports/export")).toEqual(expected);
  });

  it("is the applied one while the search box is still ahead of the list", async () => {
    const store = await loaded();
    store.reportEvidenceQuery = "build";
    store.applyEvidenceQuery();
    store.reportEvidenceQuery = "builder";

    await store.prepareMarkdown();
    expect(filterOf("/api/reports/export")).toEqual({ kind: null, query: "build" });
    exportStatus = "skipped";
    await store.exportReport("markdown");
    expect(filterOf("/api/reports/export")).toEqual({ kind: null, query: "build" });
  });

  it("is gone at once when cleared, without the search box's delay", async () => {
    const store = await loaded();
    store.reportEvidenceKind = "event";
    store.reportEvidenceQuery = "build";
    store.applyEvidenceQuery();

    store.clearEvidenceFilter("query");
    await store.prepareMarkdown();
    expect(filterOf("/api/reports/export")).toEqual({ kind: "event", query: null });

    store.clearEvidenceFilter();
    await store.prepareMarkdown();
    expect(filterOf("/api/reports/export")).toEqual({ kind: null, query: null });
    expect(store.evidenceFilterChips).toEqual([]);
    expect(store.evidenceExportNote).toBe("");
  });

  it("is applied from a search that settles while another period is loading", async () => {
    const store = useReportsStore();
    store.reportEvidenceQuery = "build";
    store.applyEvidenceQuery();
    expect(store.appliedEvidenceFilter.evidenceQuery).toBe("build");
    store.loadReport();
    await eventually(() => expect(filterOf(EVIDENCE).query).toBe("build"));
  });

  it("is named with the listed count only once the list for it has arrived", async () => {
    const store = await loaded();
    store.reportEvidenceQuery = "old";
    store.applyEvidenceQuery();
    await eventually(() =>
      expect(store.evidenceExportNote).toBe(
        t("reports.evidenceExportCounted", { count: 1, filters: t("reports.evidenceQueryChip", { value: "old" }) }),
      ),
    );

    // Until the list for the new filter arrives, no count is its.
    const filters = t("reports.evidenceQueryChip", { value: "build" });
    store.reportEvidenceQuery = "build";
    store.applyEvidenceQuery();
    expect(store.evidenceExportNote).toBe(t("reports.evidenceExportFiltered", { filters }));
    await eventually(() =>
      expect(store.evidenceExportNote).toBe(t("reports.evidenceExportCounted", { count: 1, filters })),
    );
  });

  it("never lists another filter's rows, nor the unfiltered ones, while waiting or after a failure", async () => {
    let answer!: (value: unknown) => void;
    harness.setResponder((request) => {
      const query = request.url.searchParams.get("evidenceQuery");
      if (request.url.pathname !== EVIDENCE) return reportResponder(request);
      return query === "beta" ? new Promise((resolve) => (answer = resolve)) : evidencePage(request.url);
    });
    const store = await loaded();
    const { evidence } = store.reportLists;
    const listed = () => evidence.items.flatMap((source) => source.evidence.map((item) => item.reference));
    store.setReportEvidenceActive(true);
    await eventually(() => expect(listed()).toEqual(["all"]));
    store.reportEvidenceQuery = "alpha";
    store.applyEvidenceQuery();
    expect(listed()).toEqual([]);
    await eventually(() => expect(listed()).toEqual(["alpha"]));

    store.reportEvidenceQuery = "beta";
    store.applyEvidenceQuery();
    expect(listed()).toEqual([]);
    expect(evidence.loaded).toBe(false);

    await eventually(() => expect(answer).toBeDefined());
    answer(new Response('{"error":"x"}', { status: 500, headers: { "Content-Type": "application/json" } }));
    await eventually(() => expect(evidence.error).not.toBe(""));
    expect(listed()).toEqual([]);
    expect(evidence.loaded).toBe(false);
  });
});
