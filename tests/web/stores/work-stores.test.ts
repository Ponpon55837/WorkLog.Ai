import { useQueryCache } from "@pinia/colada";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { StoreRequest } from "../helpers/store-harness.js";
import { createStoreHarness, jsonResponse } from "../helpers/store-harness.js";
import { useKnowledgeStore } from "../../../apps/web/src/stores/knowledge.js";
import { useSessionDecisionsStore } from "../../../apps/web/src/stores/session-decisions.js";
import { useReportsStore } from "../../../apps/web/src/stores/reports.js";
import { useSessionsStore } from "../../../apps/web/src/stores/sessions.js";
import { t } from "../../../apps/web/src/i18n/index.js";

const toastMocks = vi.hoisted(() => ({ showToast: vi.fn() }));

vi.mock("../../../apps/web/src/composables/useToast", () => ({
  useToast: () => ({ showToast: toastMocks.showToast }),
}));

let harness: ReturnType<typeof createStoreHarness>;

function workResponder({ url, method }: StoreRequest): unknown {
  if (url.pathname === "/api/sessions" && method === "GET") {
    const page = Number(url.searchParams.get("page") ?? 1);
    const pageSize = Number(url.searchParams.get("pageSize") ?? 10);
    return {
      items: url.searchParams.has("q") ? [{ id: "source" }, { id: "candidate" }] : [],
      ...(url.searchParams.has("q") ? { createdKnowledge: { source: 3 } } : {}),
      pageInfo: {
        page,
        pageSize,
        total: 0,
        totalPages: 1,
        from: 0,
        to: 0,
        hasPrevious: page > 1,
        hasNext: false,
      },
    };
  }
  if (url.pathname === "/api/sessions/bad") return jsonResponse({ code: "not_found", error: "English" }, 404);
  if (url.pathname === "/api/sessions/session-1") return { session: { id: "session-1", title: "First" } };
  if (url.pathname === "/api/sessions/session-2") return { session: { id: "session-2", title: "Second" } };
  if (url.pathname === "/api/sessions/session-1/edits" && method === "PUT") {
    return { outcome: "session_edits_saved", duplicate: false, session: { id: "session-1" }, idempotencyKey: "edit" };
  }
  if (url.pathname === "/api/sessions/session-1/summary" && method === "PATCH") {
    return { outcome: "summary_updated", duplicate: false, session: { id: "session-1" }, idempotencyKey: "edit" };
  }
  if (url.pathname === "/api/sessions/session-1/work-summary") {
    return {
      outcome: "work_summary_updated",
      duplicate: false,
      session: { id: "session-1" },
      idempotencyKey: "sections",
      mode: "patch",
      appliedWorkSummary: {},
    };
  }
  if (url.pathname === "/api/sessions/session-1/verification") return { outcome: "updated", sessionId: "session-1" };
  if (url.pathname === "/api/sessions/session-1/links") return { outcome: "session_link_updated", action: "linked" };
  if (url.pathname === "/api/sessions/session-1/links/session-2")
    return { outcome: "session_link_updated", action: "unlinked" };
  if (url.pathname === "/api/sessions/session-1/void")
    return { outcome: "session_void_updated", duplicate: false, session: { id: "session-1" } };
  if (url.pathname === "/api/evidence/evidence-1/void")
    return { outcome: "evidence_void_updated", evidenceId: "evidence-1" };
  if (url.pathname === "/api/reports") return { outcome: "skipped", reason: "這段期間沒有工作紀錄。" };
  return {};
}

beforeEach(() => {
  harness = createStoreHarness(workResponder);
  toastMocks.showToast.mockClear();
});

afterEach(async () => harness.cleanup());

describe("work data stores", () => {
  it("requests 20 Sessions per page by default", async () => {
    const store = useSessionsStore();
    store.setSessionsListActive(true);
    await vi.waitFor(() => expect(harness.count("/api/sessions")).toBe(1));

    expect(harness.calls.find(({ url }) => url.pathname === "/api/sessions")?.url.searchParams.get("pageSize")).toBe(
      "20",
    );
  });

  it("reads each Session's created Knowledge from the list's own response, under any filter", async () => {
    const store = useSessionsStore();
    store.setSessionsListActive(true);
    await vi.waitFor(() => expect(harness.count("/api/sessions")).toBe(1));
    expect(store.sessionsCreatedKnowledge).toEqual({});
    store.searchTerm = "relay";
    await store.loadSessions();
    await vi.waitFor(() => expect(store.sessionsCreatedKnowledge).toEqual({ source: 3 }));
    expect(harness.count("/api/insights/timeline")).toBe(0);
  });

  it("asks for the chosen verification and Knowledge upkeep filters, and clears the former", async () => {
    const sessions = useSessionsStore();
    sessions.setSessionsListActive(true);
    await vi.waitFor(() => expect(harness.count("/api/sessions")).toBe(1));
    const lastQuery = (path: string) =>
      harness.calls.filter(({ url }) => url.pathname === path).at(-1)?.url.searchParams;

    sessions.verificationFilter = "not_run";
    await vi.waitFor(() => expect(lastQuery("/api/sessions")?.get("verification")).toBe("not_run"));
    expect(sessions.hasSessionFilters).toBe(true);
    sessions.clearSessionFilters();
    expect(sessions.verificationFilter).toBe("");
    expect(sessions.hasSessionFilters).toBe(false);

    const knowledge = useKnowledgeStore();
    knowledge.setKnowledgeListActive(true);
    knowledge.knowledgePossiblyStale = "only";
    knowledge.knowledgeUnreported = "only";
    // The kind counts read the same path without these two, so the list's request is found by them.
    await vi.waitFor(() =>
      expect(
        harness.calls.some(
          ({ url }) =>
            url.searchParams.get("possiblyStale") === "true" && url.searchParams.get("unreported") === "true",
        ),
      ).toBe(true),
    );
    // A narrowed list also asks for the total without the conditions.
    await vi.waitFor(() => expect(lastQuery("/api/knowledge")?.get("pageSize")).toBe("1"));
  });

  it("keys Session list requests by every active filter and pagination value", async () => {
    const store = useSessionsStore();
    store.setSessionsListActive(true);
    await vi.waitFor(() => expect(harness.count("/api/sessions")).toBe(1));

    store.searchTerm = "  compiler  ";
    store.selectedProjectId = "project-1";
    store.dateFrom = "2026-09-01";
    store.dateTo = "2026-09-27";
    store.voidedFilter = "include";
    store.sessionPage = 2;
    store.sessionPageSize = 50;
    store.loadSessions();

    await vi.waitFor(() => expect(harness.count("/api/sessions")).toBe(2));
    const filteredRequest = harness.calls.filter(({ url }) => url.pathname === "/api/sessions")[1];
    expect(filteredRequest?.url.searchParams.get("q")).toBe("compiler");
    expect(filteredRequest?.url.searchParams.get("projectId")).toBe("project-1");
    expect(filteredRequest?.url.searchParams.get("from")).toBe("2026-09-01");
    expect(filteredRequest?.url.searchParams.get("to")).toBe("2026-09-27");
    expect(filteredRequest?.url.searchParams.get("voided")).toBe("include");
    expect(filteredRequest?.url.searchParams.get("page")).toBe("2");
    expect(filteredRequest?.url.searchParams.get("pageSize")).toBe("50");

    store.sessionPage = 3;
    await vi.waitFor(() => expect(harness.count("/api/sessions")).toBe(3));
    expect(harness.calls.filter(({ url }) => url.pathname === "/api/sessions")[2]?.url.searchParams.get("page")).toBe(
      "3",
    );
  });

  it("validates Session filters, loads the list, navigates details, and refreshes after a summary edit", async () => {
    const store = useSessionsStore();
    store.setSessionsListActive(true);
    store.dateFrom = "2026-09-10";
    store.dateTo = "2026-09-01";
    expect(store.hasSessionFilters).toBe(true);
    await store.loadSessions();
    expect(store.sessionFilterError).toBe(t("session.theStartDateMustBe"));
    expect(harness.count("/api/sessions")).toBe(0);

    store.clearSessionFilters();
    await store.loadSessions();
    await vi.waitFor(() => expect(store.sessionsLoaded).toBe(true));
    expect(store.sessionsLoaded).toBe(true);
    expect(harness.count("/api/sessions")).toBe(1);
    await store.openSessionDetail("session-1", { origin: { kind: "list", ids: ["session-1", "session-2"] } });
    expect(store.position).toEqual({ index: 0, total: 2 });
    store.openAdjacentSession(1);
    await vi.waitFor(() => expect(store.selectedDetail?.session.id).toBe("session-2"));

    await store.saveSessionEdits({
      sessionId: "session-1",
      idempotencyKey: "edit",
      baseVersion: "db.1",
      summary: "Updated",
    });
    await vi.waitFor(() => expect(harness.count("/api/sessions")).toBeGreaterThan(1));
    expect(harness.count("/api/sessions/session-1/edits", "PUT")).toBe(1);
    store.closeSessionDetail();
    expect(store.selectedDetail).toBeNull();
  });

  it("keeps a successful Session save successful when a background refresh is aborted", async () => {
    const store = useSessionsStore();
    vi.spyOn(useQueryCache(), "invalidateQueries").mockRejectedValue(new DOMException("aborted", "AbortError"));
    await expect(
      store.saveSessionEdits({
        sessionId: "session-1",
        idempotencyKey: "edit",
        baseVersion: "db.1",
        summary: "Updated",
      }),
    ).resolves.toMatchObject({ outcome: "session_edits_saved" });
    expect(harness.count("/api/sessions/session-1/edits", "PUT")).toBe(1);
  });

  it("keeps successful void and link writes successful when their read refresh is aborted", async () => {
    const store = useSessionsStore();
    vi.spyOn(useQueryCache(), "invalidateQueries").mockRejectedValue(new DOMException("aborted", "AbortError"));
    await expect(store.setSessionVoid({ sessionId: "session-1", voided: true } as never)).resolves.toMatchObject({
      outcome: "session_void_updated",
    });
    await expect(
      store.linkSessions({ sessionId: "session-1", relatedSessionId: "session-2", relation: "related" }),
    ).resolves.toMatchObject({ outcome: "session_link_updated" });
    expect(harness.count("/api/sessions/session-1/void", "PATCH")).toBe(1);
    expect(harness.count("/api/sessions/session-1/links", "POST")).toBe(1);
  });

  it("preserves a created Knowledge and its promoted source when SSE supersedes their refreshes", async () => {
    harness.setResponder(({ url, method }) => {
      if (url.pathname === "/api/knowledge" && method === "POST")
        return { outcome: "knowledge_recorded", knowledge: { id: "knowledge-1" } };
      if (url.pathname === "/api/session-decisions/decision-1/review")
        return { outcome: "session_decision_reviewed", decision: { reviewStatus: "promoted" } };
      return {};
    });
    const refresh = vi
      .spyOn(useQueryCache(), "invalidateQueries")
      .mockRejectedValue(new DOMException("Superseded by SSE", "AbortError"));
    await expect(
      useKnowledgeStore().recordKnowledge({
        projectRoot: "/fixture",
        idempotencyKey: "promotion",
        sessionId: "session-1",
        kind: "decision",
        title: "Decision",
        body: "Confirmed source.",
      }),
    ).resolves.toMatchObject({ outcome: "knowledge_recorded" });
    await expect(
      useSessionDecisionsStore().reviewDecision({
        decisionId: "decision-1",
        projectRoot: "/fixture",
        reviewStatus: "promoted",
        knowledgeId: "knowledge-1",
      }),
    ).resolves.toMatchObject({ outcome: "session_decision_reviewed" });
    expect(harness.count("/api/knowledge", "POST")).toBe(1);
    expect(harness.count("/api/session-decisions/decision-1/review", "PATCH")).toBe(1);
    expect(refresh).toHaveBeenCalled();
  });

  it("reports a Session list that never loaded as an error, not as an empty list", async () => {
    harness.setResponder(({ url, method }) =>
      url.pathname === "/api/sessions"
        ? jsonResponse({ code: "internal_error", error: "Internal server error." }, 500)
        : workResponder({ url, method, body: undefined, signal: undefined }),
    );
    const store = useSessionsStore();
    store.setSessionsListActive(true);
    await store.loadSessions();

    await vi.waitFor(() => expect(store.sessionsError).toBe(t("sessions.couldNotLoadWorkHistory")));
    expect(store.sessionsLoaded).toBe(false);
    expect(store.sessions).toEqual([]);

    harness.setResponder(workResponder);
    await store.retrySessions();
    await vi.waitFor(() => expect(store.sessionsLoaded).toBe(true));
    expect(store.sessionsError).toBe("");
  });

  it("exposes how many records a list search skipped as too large, and nothing for ordinary answers", async () => {
    const page = { page: 1, pageSize: 10, total: 0, totalPages: 1, from: 0, to: 0, hasPrevious: false, hasNext: false };
    harness.setResponder(({ url, method }) => {
      if (url.pathname === "/api/sessions") return { items: [], pageInfo: page, searchSkippedRecords: 2 };
      if (url.pathname === "/api/knowledge")
        return { outcome: "knowledge", projects: [], items: [], pageInfo: page, searchSkippedRecords: 1 };
      return workResponder({ url, method, body: undefined, signal: undefined });
    });
    const sessions = useSessionsStore();
    sessions.setSessionsListActive(true);
    await vi.waitFor(() => expect(sessions.sessionsSkippedRecords).toBe(2));
    const knowledge = useKnowledgeStore();
    knowledge.setKnowledgeListActive(true);
    await vi.waitFor(() => expect(knowledge.knowledgeSkippedRecords).toBe(1));
    expect(t("common.searchSkippedRecords", { count: 2 })).toMatch(/2/);

    harness.setResponder(workResponder);
    sessions.searchTerm = "ordinary";
    sessions.loadSessions();
    await vi.waitFor(() =>
      expect(harness.calls.some(({ url }) => url.searchParams.get("q") === "ordinary")).toBe(true),
    );
    await vi.waitFor(() => expect(sessions.sessionsSkippedRecords).toBe(0));
  });

  it("maps a report API error and blocks incomplete or oversized custom ranges before fetching", async () => {
    const store = useReportsStore();
    store.reportPeriod = "custom";
    store.reportRange = { from: "", to: "" };
    await store.loadReport();
    expect(store.reportError).toBe(t("reports.chooseTheStartAndEnd"));
    expect(harness.count("/api/reports")).toBe(0);

    store.reportRange = { from: "2025-01-01", to: "2026-09-27" };
    await store.loadReport();
    expect(store.reportError).toBe(t("reports.aCustomRangeCanSpan", { days: 366 }));
    expect(harness.count("/api/reports")).toBe(0);

    store.reportPeriod = "week";
    harness.setResponder(({ url }) =>
      url.pathname === "/api/reports"
        ? jsonResponse({ code: "service_unavailable", error: "English detail" }, 503)
        : workResponder({ url, method: "GET", body: undefined, signal: undefined }),
    );
    store.loadReport();
    await vi.waitFor(() => expect(store.reportError).toBe(t("format.theServiceIsTemporarilyUnavailable")));
    expect(store.reportError).toBe(t("format.theServiceIsTemporarilyUnavailable"));
    expect(store.report).toBeNull();
    expect(store.reportComparisons).toEqual([]);
    await store.loadReportEvidence();
    await store.loadReportSynthesis();
    expect(harness.count("/api/sessions")).toBe(0);
  });

  it("loads link candidates, saves all editor sections, updates void state, and restores the prior detail on failure", async () => {
    const store = useSessionsStore();
    await store.loadSessions();
    store.openLinkCandidates("source", " candidate ");
    await vi.waitFor(() => expect(store.linkCandidates).toHaveLength(1));
    expect(store.linkCandidates[0]?.id).toBe("candidate");
    store.searchLinkCandidates("updated");
    await vi.waitFor(() =>
      expect(harness.calls.filter(({ url }) => url.pathname === "/api/sessions").length).toBeGreaterThan(2),
    );
    store.closeLinkCandidates();
    expect(store.linkCandidates).toEqual([]);

    // One save is one request, whichever parts it carries (#675): no part can land without the others.
    const editsBefore = harness.count("/api/sessions/session-1/edits", "PUT");
    await store.saveSessionEdits({
      sessionId: "session-1",
      baseVersion: "db.1",
      idempotencyKey: "edit",
      title: "Renamed",
      summary: "Updated",
      workSummary: { outcomes: ["Outcome"] },
      verification: { status: "passed" } as never,
    });
    expect(harness.count("/api/sessions/session-1/edits", "PUT")).toBe(editsBefore + 1);
    for (const part of ["title", "summary", "work-summary", "verification"]) {
      expect(harness.count(`/api/sessions/session-1/${part}`, "PATCH"), part).toBe(0);
    }
    await store.linkSessions({ sessionId: "session-1", relatedSessionId: "session-2", relation: "related" });
    await store.unlinkSessions({ sessionId: "session-1", relatedSessionId: "session-2" });
    await store.setSessionVoid({ sessionId: "session-1", voided: true } as never);
    await store.setEvidenceVoid({ sessionId: "session-1", evidenceId: "evidence-1", voided: true } as never);
    expect(harness.count("/api/sessions/session-1/links", "POST")).toBe(1);
    expect(harness.count("/api/sessions/session-1/links/session-2", "DELETE")).toBe(1);

    await store.openSessionDetail("session-1");
    await store.openSessionDetail("bad");
    expect(store.selectedDetail?.session.id).toBe("session-1");
    expect(toastMocks.showToast).toHaveBeenLastCalledWith(t("format.theRequestedDataWasNot"), "danger");
  });
});

describe("the previous and next list of an open Session", () => {
  it("comes only from the entry that opened it, so a single Session opened later has no list", async () => {
    const store = useSessionsStore();
    await store.openSessionDetail("session-1", { origin: { kind: "list", ids: ["session-1", "session-2"] } });
    expect(store.position).toEqual({ index: 0, total: 2 });

    await store.openSessionDetail("session-1");
    expect(store.position).toEqual({ index: -1, total: 0 });
    store.openAdjacentSession(1);
    expect(store.selectedDetail?.session.id).toBe("session-1");
    expect(harness.count("/api/sessions/session-2")).toBe(0);
  });

  it("keeps the list the shown Session was opened with when another entry fails to open", async () => {
    const store = useSessionsStore();
    await store.openSessionDetail("session-1", { origin: { kind: "list", ids: ["session-1", "session-2"] } });
    await store.openSessionDetail("bad", { origin: { kind: "list", ids: ["bad"] } });
    expect(store.selectedDetail?.session.id).toBe("session-1");
    expect(store.position).toEqual({ index: 0, total: 2 });
    store.openAdjacentSession(1);
    await vi.waitFor(() => expect(store.selectedDetail?.session.id).toBe("session-2"));
    expect(store.position).toEqual({ index: 1, total: 2 });
  });

  it("drops a Session deleted since the list was opened and moves on to the one after it", async () => {
    const store = useSessionsStore();
    await store.openSessionDetail("session-1", { origin: { kind: "list", ids: ["session-1", "bad", "session-2"] } });
    store.openAdjacentSession(1);
    await vi.waitFor(() => expect(store.selectedDetail?.session.id).toBe("session-2"));
    expect(store.position).toEqual({ index: 1, total: 2 });
    expect(toastMocks.showToast).not.toHaveBeenCalled();
  });

  it("keeps the shown Session selected until the next one has loaded, and a close cancels a load in flight", async () => {
    const store = useSessionsStore();
    await store.openSessionDetail("session-1", { origin: { kind: "list", ids: ["session-1", "session-2"] } });
    const loading = store.openSessionDetail("session-2");
    expect(store.selectedDetail?.session.id).toBe("session-1");
    expect(store.position).toEqual({ index: 0, total: 2 });
    store.closeSessionDetail();
    await loading;
    expect(store.selectedDetail).toBeNull();
  });

  it("stays on the shown Session when the only Session after it was deleted", async () => {
    const store = useSessionsStore();
    await store.openSessionDetail("session-1", { origin: { kind: "list", ids: ["session-1", "bad"] } });
    store.openAdjacentSession(1);
    await vi.waitFor(() => expect(store.position).toEqual({ index: 0, total: 1 }));
    expect(store.selectedDetail?.session.id).toBe("session-1");
    expect(toastMocks.showToast).not.toHaveBeenCalled();
  });
});

describe("the attachment a report selected", () => {
  it("is named by its id, and each selection is a new request, even of the same attachment", async () => {
    const store = useSessionsStore();
    await store.openSessionDetail("session-1", { evidenceId: "evidence-before" });
    const first = store.evidenceFocus;
    expect(first).toMatchObject({ evidenceId: "evidence-before" });

    await store.openSessionDetail("session-1", { evidenceId: "evidence-after" });
    expect(store.evidenceFocus).toMatchObject({ evidenceId: "evidence-after" });
    const second = store.evidenceFocus!.request;
    expect(second).toBeGreaterThan(first!.request);
    await store.openSessionDetail("session-1", { evidenceId: "evidence-after" });
    expect(store.evidenceFocus!.request).toBeGreaterThan(second);
  });

  it("stays with the shown Session when another fails to open, and leaves with a plain open, a step or a close", async () => {
    const store = useSessionsStore();
    await store.openSessionDetail("session-1", {
      origin: { kind: "list", ids: ["session-1", "session-2"] },
      evidenceId: "evidence-1",
    });
    await store.openSessionDetail("bad", { evidenceId: "evidence-9" });
    expect(store.evidenceFocus).toMatchObject({ evidenceId: "evidence-1" });
    store.openAdjacentSession(1);
    await vi.waitFor(() => expect(store.selectedDetail?.session.id).toBe("session-2"));
    expect(store.evidenceFocus).toBeNull();

    await store.openSessionDetail("session-1", { evidenceId: "evidence-1" });
    await store.openSessionDetail("session-1");
    expect(store.evidenceFocus).toBeNull();
    await store.openSessionDetail("session-1", { evidenceId: "evidence-1" });
    store.closeSessionDetail();
    expect(store.evidenceFocus).toBeNull();
  });
});

describe("a Session's links pages", () => {
  it("reads one page per load; pages that come back empty with a cursor say so and the next load continues", async () => {
    const link = (sessionId: string) => ({
      sessionId,
      title: sessionId,
      completedAt: "2031-03-01T00:00:00.000Z",
      relation: "related",
    });
    harness.setResponder((input) => {
      if (input.url.pathname === "/api/sessions/hub")
        return {
          session: { id: "hub", title: "Hub" },
          links: {
            items: [link("first")],
            completeness: { state: "partial", reason: "page_limit", nextCursor: "c1" },
          },
        };
      if (input.url.pathname !== "/api/sessions/hub/links") return workResponder(input);
      const cursor = input.url.searchParams.get("cursor");
      const page = (items: unknown[], next?: string) => ({
        outcome: "session_links_page",
        sessionId: "hub",
        items,
        completeness: next ? { state: "partial", reason: "work_budget", nextCursor: next } : { state: "complete" },
      });
      if (cursor === "c1") return page([], "c2");
      if (cursor === "c2") return page([], "c3");
      if (cursor === "c3")
        return {
          ...page([link("second")], "c4"),
          completeness: { state: "partial", reason: "page_limit", nextCursor: "c4" },
        };
      return page([]);
    });
    const store = useSessionsStore();
    await store.openSessionDetail("hub");
    await vi.waitFor(() => expect(store.linksHaveMore).toBe(true));

    for (const sent of [1, 2]) {
      await store.loadMoreLinks();
      expect(harness.count("/api/sessions/hub/links")).toBe(sent);
      expect(store.linksCheckedNothing).toBe(true);
      expect(store.selectedLinks.map((item) => item.sessionId)).toEqual(["first"]);
    }
    await store.loadMoreLinks();
    expect(store.selectedLinks.map((item) => item.sessionId)).toEqual(["first", "second"]);
    expect(harness.count("/api/sessions/hub/links")).toBe(3);
    expect(store.linksCheckedNothing).toBe(false);
    expect(store.linksHaveMore).toBe(true);

    await store.loadMoreLinks();
    expect(store.linksHaveMore).toBe(false);
    expect(harness.count("/api/sessions/hub/links")).toBe(4);
  });
});

describe("a Session's links pages that do not move", () => {
  const detail = (items: unknown[], nextCursor: string) => ({
    session: { id: "hub", title: "Hub" },
    links: { items, completeness: { state: "partial", reason: "work_budget", nextCursor } },
  });
  const link = { sessionId: "only", title: "only", completedAt: "2031-03-01T00:00:00.000Z", relation: "related" };

  it("stops with an error after one request when the server sends back the cursor it was given", async () => {
    harness.setResponder((input) => {
      if (input.url.pathname === "/api/sessions/hub") return detail([link], "same");
      if (input.url.pathname !== "/api/sessions/hub/links") return workResponder(input);
      return {
        outcome: "session_links_page",
        sessionId: "hub",
        items: [],
        completeness: { state: "partial", reason: "work_budget", nextCursor: "same" },
      };
    });
    const store = useSessionsStore();
    await store.openSessionDetail("hub");
    await vi.waitFor(() => expect(store.linksHaveMore).toBe(true));
    await store.loadMoreLinks();
    expect(harness.count("/api/sessions/hub/links")).toBe(1);
    expect(store.linksError).toBe(t("session.couldNotLoadLinks"));
    expect(store.linksHaveMore).toBe(false);
  });

  it("shows an empty first page with a cursor as checked rows with nothing to list, and sends nothing by itself", async () => {
    harness.setResponder((input) => {
      if (input.url.pathname === "/api/sessions/hub") return detail([], "c1");
      if (input.url.pathname !== "/api/sessions/hub/links") return workResponder(input);
      return { outcome: "session_links_page", sessionId: "hub", items: [link], completeness: { state: "complete" } };
    });
    const store = useSessionsStore();
    await store.openSessionDetail("hub");
    await vi.waitFor(() => expect(store.linksHaveMore).toBe(true));
    expect(store.linksCheckedNothing).toBe(true);
    expect(harness.count("/api/sessions/hub/links")).toBe(0);
    await store.loadMoreLinks();
    expect(store.selectedLinks.map((item) => item.sessionId)).toEqual(["only"]);
    expect(harness.count("/api/sessions/hub/links")).toBe(1);
    expect(store.linksHaveMore).toBe(false);
  });
});
