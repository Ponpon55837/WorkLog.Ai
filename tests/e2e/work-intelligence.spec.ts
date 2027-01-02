import { openStatusFold } from "./helpers/status-fold.js";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { DatabaseSync } from "node:sqlite";
import { AxeBuilder } from "@axe-core/playwright";
import { devices, expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { SystemAgentConnections } from "../../packages/core/src/index.js";
import { canonicalizeProjectRoot, WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { goToPage } from "./helpers/nav.js";
import { nameStartingWith } from "./helpers/accessible-name.js";
import { saveKnowledgePageAfterReading, withAgentStore } from "./helpers/agent-store.js";
import { filterSelect } from "./helpers/filter-select.js";
import { dayNameIn, dayNamePattern, LANGUAGE_NAMES, textIn, tt, ttPattern } from "./helpers/i18n.js";
import { scrollVirtualListToRow } from "./helpers/virtual-list.js";
import { currentReviewToken } from "../helpers/knowledge-page-fixture.js";
import { openOverview } from "./helpers/overview.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const projectRoot = process.cwd();
// Report calendar dates follow the host time zone, like the server computing them.
const reportDate = new Date().toLocaleDateString("sv-SE");
// A report covers the sessions whose `completedAt` falls in its dates, so a test that reads back the record it made
// names the date of that record: "today" may be another day by the time the request is made (a run that crosses midnight).
const reportDateOf = (completedAt: string) => new Date(completedAt).toLocaleDateString("sv-SE");

type ProjectRecord = { id: string };
type SessionRecord = { id: string; completedAt: string };
type ApiResult<T> = T & { outcome?: string; reason?: string };

// Design change: the first page is headed by today's date ("今天，…"), not "工作總覽".
const todayHeading = ttPattern("dashboard.todayHeading");
const todayHeadingEnglish = new RegExp(`^${textIn("en-US", "dashboard.todayHeading").split("{date}")[0]!}`);
const pageRoutes: ReadonlyArray<readonly [string, string | RegExp]> = [
  ["/dashboard", todayHeading],
  ["/sessions", tt("common.workHistory")],
  ["/sessions/outstanding", tt("common.workHistory")],
  ["/reports", tt("nav.reports")],
  ["/knowledge", tt("nav.knowledge")],
  ["/graph", tt("nav.workGraph")],
  ["/projects", tt("common.project")],
];
const accessibilityRoutes: ReadonlyArray<readonly [string, string | RegExp]> = [
  ...pageRoutes,
  // Design change: the status page is titled with its conclusion; its first section names the page's content.
  ["/system-status", tt("manage.currentState")],
  ["/projects/backup", tt("common.project")],
  ["/knowledge/pages", tt("nav.knowledge")],
  ["/graph/hotspots", tt("nav.workGraph")],
  ["/graph/timeline", tt("nav.workGraph")],
  ["/knowledge/candidates", tt("nav.knowledge")],
  ["/knowledge/decisions", tt("nav.knowledge")],
];

async function postJson<T>(request: APIRequestContext, endpoint: string, body: unknown): Promise<ApiResult<T>> {
  const response = await request.post(endpoint, { data: body });
  expect(response.ok(), `${endpoint} returned ${response.status()}`).toBeTruthy();
  return (await response.json()) as ApiResult<T>;
}

async function getOutstandingItemTotal(
  request: APIRequestContext,
  projectId: string,
  status: "pending" | "completed" | "not_needed",
): Promise<number> {
  const response = await request.get("/api/outstanding-items", {
    params: { projectId, status, page: 1, pageSize: 100 },
  });
  expect(response.ok(), `/api/outstanding-items returned ${response.status()}`).toBeTruthy();
  const result = (await response.json()) as { outcome?: string; pageInfo?: { total?: number } };
  expect(result.outcome).toBe("outstanding_items");
  if (typeof result.pageInfo?.total !== "number") {
    throw new Error("Expected the outstanding-items response to include a total count.");
  }
  return result.pageInfo.total;
}

/** Matches the count as a whole number, so a total of 5 is not satisfied by 15 or 50. */
/** The version total and the newest version in full: the list gives summaries, the newest is read by its ID. */
async function newestPageVersion(
  request: APIRequestContext,
  pageId: string,
): Promise<{ versionCount: number; version: { version: number; sections: Array<{ content: string }> } }> {
  const listed = (await (await request.get(`/api/knowledge-pages/${pageId}/versions?limit=1`)).json()) as {
    versions: Array<{ id: string }>;
  };
  const counted = (await (await request.get(`/api/knowledge-pages/${pageId}/version-count`)).json()) as {
    versionCount: number;
  };
  const read = (await (
    await request.get(`/api/knowledge-pages/${pageId}/versions/${listed.versions[0]!.id}`)
  ).json()) as { version: { version: number; sections: Array<{ content: string }> } };
  return { versionCount: counted.versionCount, version: read.version };
}

function wholeNumber(value: number): RegExp {
  return new RegExp(`(?<!\\d)${value}(?!\\d)`);
}

async function getPendingOutstandingTotal(request: APIRequestContext): Promise<number> {
  const response = await request.get("/api/outstanding-items", { params: { status: "pending", page: 1, pageSize: 1 } });
  expect(response.ok(), `/api/outstanding-items returned ${response.status()}`).toBeTruthy();
  const result = (await response.json()) as { pageInfo: { total: number } };
  return result.pageInfo.total;
}

/** Design change: asking for candidates is a row under the list, opened beside it. */
async function openCandidateRequests(page: Page): Promise<Locator> {
  await page
    .getByTestId("knowledge-pending")
    .getByRole("button", { name: tt("knowledge.askCandidatesRow") })
    .click();
  return page.getByTestId("knowledge-candidate-requests");
}

/** Design change: a candidate's row opens it beside the list, where its actions are. */
async function openCandidate(page: Page, title: string): Promise<Locator> {
  await page.getByTestId("knowledge-candidate-row").filter({ hasText: title }).getByRole("button").click();
  const reader = page.getByTestId("knowledge-candidate");
  await expect(reader).toContainText(title);
  return reader;
}

async function submitKnowledgeCandidateForReview(
  page: Page,
  input: { title: string; body: string; rationale: string },
): Promise<string> {
  await page.goto("/knowledge/candidates");
  const candidates = await openCandidateRequests(page);
  await candidates.getByRole("button", { name: tt("knowledge.synthesizeCandidates") }).click();
  await page.getByRole("menuitem", { name: "Browser Regression Fixture" }).click();
  await expect(candidates.getByTestId("knowledge-candidates-open-request")).toBeVisible();
  await expect(candidates).toContainText(tt("knowledge.candidateRequestCommand"));

  const candidateId = withAgentStore((store) => {
    const context = store.getKnowledgeCandidateContext({ projectRoot });
    if (context.outcome !== "knowledge_candidate_context") {
      throw new Error(`Expected candidate context, got ${context.outcome}`);
    }
    const sourceSession = context.sessions[0];
    if (!sourceSession) {
      throw new Error("Expected an eligible fixture Session for the Knowledge candidate.");
    }
    const submitted = store.submitKnowledgeCandidates({
      requestId: context.request.id!,
      candidates: [
        {
          sourceSessionId: sourceSession.id,
          kind: "gotcha",
          title: input.title,
          body: input.body,
          rationale: input.rationale,
        },
      ],
    });
    if (submitted.outcome !== "knowledge_candidates_submitted") {
      throw new Error(`Expected submitted Knowledge candidates, got ${submitted.outcome}`);
    }
    const candidate = submitted.candidates[0];
    if (!candidate) {
      throw new Error("Expected the Agent to submit one Knowledge candidate.");
    }
    return candidate.id;
  });

  await expect(page.getByTestId("knowledge-candidate-row").filter({ hasText: input.title })).toBeVisible({
    timeout: 15_000,
  });
  return candidateId;
}

const entriesTab = new RegExp(`^${tt("knowledge.entries")}`);

async function expectBoundedVirtualList(page: Page, name: string): Promise<Locator> {
  const list = page.getByRole("list", { name });
  await expect(list).toBeVisible();
  await expect(list).toHaveAttribute("tabindex", "0");
  await expect(list).toHaveCSS("overflow-y", "auto");
  const visibleItems = await list.getByRole("listitem").count();
  expect(visibleItems).toBeGreaterThan(0);
  expect(visibleItems).toBeLessThan(25);
  const dimensions = await list.evaluate((element) => ({
    clientHeight: element.clientHeight,
    scrollHeight: element.scrollHeight,
  }));
  expect(dimensions.scrollHeight).toBeGreaterThan(dimensions.clientHeight);
  return list;
}

/** A list of a report chapter: every row is there and the list has no scroll of its own. */
async function expectListScrollsWithReader(page: Page, name: string): Promise<void> {
  const list = page.getByRole("list", { name });
  await expect(list).toBeVisible();
  await expect(list).not.toHaveAttribute("tabindex", "0");
  await expect(list).toHaveCSS("overflow-y", "visible");
  expect(await list.getByRole("listitem").count()).toBeGreaterThan(0);
}

/** The foot stands after its list; scrolling the reader brings all of it into the window. */
async function expectListFootReachable(page: Page, name: string): Promise<void> {
  const shown = page.getByTestId(`${name}-shown`);
  await shown.scrollIntoViewIfNeeded();
  // All but the fraction of a pixel a fractional row height leaves below the fold.
  await expect(shown).toBeInViewport({ ratio: 0.98 });
}

async function projectRowNamed(page: Page, name: string): Promise<Locator> {
  const list = page.getByRole("list", { name: tt("projects.projectList") });
  return scrollVirtualListToRow(list, list.getByTestId("project-row").filter({ hasText: name }));
}

/** Design change: a project's actions are in the reader, opened from its row in the management list. */
async function openProject(page: Page, name: string): Promise<Locator> {
  await (await projectRowNamed(page, name)).getByRole("button", { name, exact: true }).click();
  const detail = page.getByTestId("project-detail");
  await expect(detail.getByRole("heading", { level: 1, name, exact: true })).toBeVisible();
  return detail;
}

async function expectPanelToFillViewport(list: Locator): Promise<void> {
  // At its 180px minimum the list overflows the page on purpose instead of filling it.
  await expect.poll(() => list.evaluate((element) => element.clientHeight)).toBeGreaterThan(0);
  if ((await list.evaluate((element) => element.clientHeight)) <= 181) return;
  // Content above the list can push it below the viewport, where it keeps its default height.
  if (!(await list.evaluate((element) => element.classList.contains("virtual-list-fit-viewport-to-panel")))) return;
  await expect
    .poll(() =>
      list.evaluate((element) => {
        const main = document.querySelector<HTMLElement>("#main");
        const panel = element.closest<HTMLElement>(".ui-box");
        const bottomInset =
          Number.parseFloat(window.getComputedStyle(document.documentElement).getPropertyValue("--space-6")) || 24;
        return main && panel
          ? Math.abs(main.getBoundingClientRect().bottom - panel.getBoundingClientRect().bottom - bottomInset)
          : NaN;
      }),
    )
    .toBeLessThanOrEqual(2);
  if (await list.evaluate((element) => element.classList.contains("virtual-list-fit-viewport-to-panel-shared-fill"))) {
    await expect
      .poll(() =>
        list.evaluate((element) => {
          const main = document.querySelector<HTMLElement>("#main");
          if (!main) return NaN;
          const panel = element.closest<HTMLElement>(".ui-box");
          const bottomInset =
            Number.parseFloat(window.getComputedStyle(document.documentElement).getPropertyValue("--space-6")) || 24;
          const siblingBottom = Math.max(
            0,
            ...[...main.querySelectorAll<HTMLElement>(".ui-box")]
              .filter((box) => box !== panel && !box.contains(panel) && !panel?.contains(box))
              .map((box) => box.getBoundingClientRect().bottom),
          );
          const siblingOverflow = Math.max(0, siblingBottom + bottomInset - main.getBoundingClientRect().bottom);
          return main.scrollHeight - main.clientHeight - siblingOverflow;
        }),
      )
      .toBeLessThanOrEqual(1);
  }
}

/** A workbench column has no card to measure: it ends where the page does, and the page does not scroll. */
async function expectColumnToFillViewport(list: Locator): Promise<void> {
  await expect
    .poll(() =>
      list.evaluate((element) => {
        const main = document.querySelector<HTMLElement>("#main");
        const column = element.closest<HTMLElement>(".workbench__list");
        if (!main || !column) return NaN;
        return Math.max(
          Math.abs(main.getBoundingClientRect().bottom - column.getBoundingClientRect().bottom),
          main.scrollHeight - main.clientHeight,
        );
      }),
    )
    .toBeLessThanOrEqual(1);
}

async function expectListToMeetPagination(list: Locator): Promise<void> {
  await expect
    .poll(() =>
      list.evaluate((element) => {
        const footer =
          element.closest<HTMLElement>(".ui-box")?.querySelector<HTMLElement>(".ui-box__footer") ??
          element.closest<HTMLElement>(".workbench__list")?.querySelector<HTMLElement>(".workbench__foot");
        return footer ? Math.abs(footer.getBoundingClientRect().top - element.getBoundingClientRect().bottom) : NaN;
      }),
    )
    .toBeLessThanOrEqual(1);
}

async function expectUserScrollsListInternally(page: Page, name: string): Promise<void> {
  const list = page.getByRole("list", { name });
  const pageScroller = page.locator("#main");
  await list.evaluate((element) => {
    element.scrollTop = 0;
  });
  await list.scrollIntoViewIfNeeded();
  await list.getByRole("listitem").first().hover();
  const pageScrollTop = await pageScroller.evaluate((element) => element.scrollTop);
  // Chromium can drop a wheel sent right after a viewport resize and reload, so send it again until the list scrolls.
  const wheelLandsWithinMs = 1_000; // Not a hang bound: a short look, so that a dropped wheel is soon sent again.
  await expect(async () => {
    await page.mouse.wheel(0, 240);
    await expect
      .poll(() => list.evaluate((element) => element.scrollTop), { timeout: wheelLandsWithinMs })
      .toBeGreaterThan(0);
  }).toPass({ timeout: 8000 });
  await expect(pageScroller).toHaveJSProperty("scrollTop", pageScrollTop);

  await list.evaluate((element) => {
    element.scrollTop = 0;
  });
  await list.press("PageDown");
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBeGreaterThan(0);
  await expect(pageScroller).toHaveJSProperty("scrollTop", pageScrollTop);
}

/** Design change: the version history is a fold of the column beside the page, not part of the page. */
function versionsOf(panel: Locator): Locator {
  return panel.page().getByTestId("knowledge-page-history");
}

async function openVersions(panel: Locator): Promise<void> {
  await versionsOf(panel)
    .locator("summary", { hasText: tt("knowledge.versionHistory") })
    .click();
}

async function expectListFootVisibleWithinViewport(page: Page, name: string): Promise<void> {
  const shown = page.getByTestId(`${name}-shown`);
  await expect(shown).toBeVisible();
  // A list that flows with the page (phone) puts its footer below the fold.
  await shown.scrollIntoViewIfNeeded();
  // Design change: a report scrolls inside its reading column, and on a phone its footer wraps to a second row,
  // so the whole footer is brought into view, not only its first row.
  if (page.viewportSize()!.width < 640) {
    await shown.evaluate((element) => element.closest(".ui-box__footer")?.scrollIntoView({ block: "nearest" }));
  }
  const bounds = await shown.evaluate((element) => {
    // Design change: a list-and-reader page keeps how much it shows, and the way to more, in the list column's foot.
    const footer = element.closest<HTMLElement>(".ui-box__footer, .workbench__foot");
    const main = element.closest<HTMLElement>("main");
    const foot = footer?.querySelector<HTMLElement>(".ui-load-more");
    if (!footer || !main) {
      return null;
    }
    const controlBottoms = [element.getBoundingClientRect().bottom, foot?.getBoundingClientRect().bottom ?? 0];
    return {
      footerTop: footer.getBoundingClientRect().top,
      footerBottom: footer.getBoundingClientRect().bottom,
      controlsBottom: Math.max(...controlBottoms),
      mainTop: main.getBoundingClientRect().top,
      mainBottom: main.getBoundingClientRect().bottom,
    };
  });
  expect(bounds).not.toBeNull();
  if (!bounds) {
    throw new Error("Expected the list to end in a visible footer.");
  }
  expect(bounds.footerTop, JSON.stringify(bounds)).toBeGreaterThanOrEqual(bounds.mainTop - 1);
  expect(bounds.footerBottom, JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.mainBottom + 1);
  expect(bounds.controlsBottom, JSON.stringify(bounds)).toBeLessThanOrEqual(bounds.mainBottom + 1);
}

async function expectNoHorizontalOverflow(page: Page): Promise<void> {
  const dimensions = await page.evaluate(() => ({
    viewport: window.innerWidth,
    document: document.documentElement.scrollWidth,
  }));
  expect(dimensions.document).toBeLessThanOrEqual(dimensions.viewport + 1);
}

// The Session panel: beside the work history it is a region, over any other page a dialog. Found by element and name.
function sessionPanelOf(page: Page, label: string): Locator {
  return page.locator(`.ui-side-panel[aria-label="${label}"]`);
}

async function startSelecting(page: Page): Promise<void> {
  await page.getByRole("button", { name: tt("outstanding.selectItems") }).click();
}

test.describe("Work Intelligence browser regression", () => {
  // This suite shares fixtures created in beforeAll; retrying it recreates and layers those fixtures.
  test.describe.configure({ mode: "serial", retries: 0 });

  let projectId = "";
  let sessionId = "";
  let otherProjectId = "";

  test.beforeAll(async ({ request }) => {
    const project = await postJson<ProjectRecord>(request, "/api/projects", {
      name: "Browser Regression Fixture",
      rootPath: projectRoot,
    });
    projectId = project.id;

    const trackedProject = await request.patch(`/api/projects/${projectId}`, {
      data: { status: "tracked" },
    });
    expect(trackedProject.ok()).toBeTruthy();

    const otherProject = await postJson<ProjectRecord>(request, "/api/projects", {
      name: "Outstanding Filter Fixture",
      rootPath: `${projectRoot}/e2e-outstanding-filter-fixture`,
    });
    otherProjectId = otherProject.id;
    const trackedOtherProject = await request.patch(`/api/projects/${otherProjectId}`, {
      data: { status: "tracked" },
    });
    expect(trackedOtherProject.ok()).toBeTruthy();

    const finalized = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `browser-regression-${process.pid}`,
      title: "Browser regression fixture session",
      summary: "Fixture data used to exercise the Work Intelligence UI.",
      workSummary: {
        outcomes: ["The browser fixture remains readable."],
        scope: ["The primary Work Intelligence views."],
        decisions: [
          "Use one isolated SQLite fixture.",
          { text: "Confirm this Agent choice in the Web review queue.", origin: "agent_autonomous" },
          { text: "Promote this Agent choice into Knowledge.", origin: "agent_autonomous" },
          { text: "Reject this Agent choice in the Web review queue.", origin: "agent_autonomous" },
        ],
        verification: ["Browser regression fixture is deterministic."],
        nextSteps: ["Keep the UI regression suite green."],
      },
      changedFiles: ["README.md"],
      verification: {
        status: "passed",
        summary: "Browser regression fixture is deterministic.",
      },
      events: [{ type: "verification", summary: "Fixture verification completed." }],
      completedAt: new Date().toISOString(),
    });
    sessionId = finalized.session.id;

    const otherFinalized = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot: `${projectRoot}/e2e-outstanding-filter-fixture`,
      idempotencyKey: `browser-regression-outstanding-other-${process.pid}`,
      title: "Outstanding filter fixture session",
      summary: "A second project provides an outstanding-item filter fixture.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: [
          "Check the other project filter.",
          ...Array.from(
            { length: 19 },
            (_, index) => `Batch limit fixture item ${String(index + 1).padStart(3, "0")}.`,
          ),
        ],
      },
      changedFiles: [],
      verification: { status: "passed", summary: "Outstanding filter fixture is deterministic." },
      completedAt: new Date(Date.now() - 30_000).toISOString(),
    });
    expect(otherFinalized.session.id).toBeTruthy();

    // Five additional synthetic Sessions bring this project's pending queue to 120 items,
    // allowing the browser test to exercise the 100-item per-page selection cap.
    for (let group = 0; group < 5; group += 1) {
      const firstItemNumber = 20 + group * 20;
      const batchFixture = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
        projectRoot: `${projectRoot}/e2e-outstanding-filter-fixture`,
        idempotencyKey: `browser-regression-outstanding-batch-${process.pid}-${group + 1}`,
        title: `Outstanding batch fixture session ${group + 1}`,
        summary: "Synthetic nextSteps exercise bounded batch selection and undo.",
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: Array.from(
            { length: 20 },
            (_, index) => `Batch limit fixture item ${String(firstItemNumber + index + 1).padStart(3, "0")}.`,
          ),
        },
        changedFiles: [],
        verification: { status: "passed", summary: "Outstanding batch fixture is deterministic." },
        completedAt: new Date(Date.now() - (group + 2) * 30_000).toISOString(),
      });
      expect(batchFixture.session.id).toBeTruthy();
    }

    const evidence = await request.post(`/api/sessions/${sessionId}/evidence`, {
      data: {
        kind: "test",
        reference: "pnpm test:e2e",
        summary: "Browser regression fixture evidence.",
      },
    });
    expect(evidence.ok()).toBeTruthy();

    const knowledge = await postJson(request, "/api/knowledge", {
      projectRoot,
      idempotencyKey: `browser-regression-knowledge-${process.pid}`,
      kind: "decision",
      title: "Browser regression fixture decision",
      body: "The browser suite uses an isolated SQLite database.",
      sessionId,
      tags: ["e2e", "testing"],
      references: ["playwright.config.ts"],
    });
    expect(knowledge.outcome).toBe("knowledge_recorded");

    for (let index = 1; index <= 24; index += 1) {
      const extraSession = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
        projectRoot,
        idempotencyKey: `browser-regression-extra-${process.pid}-${index}`,
        title: `Browser regression extra session ${index}`,
        summary: "Additional fixture data used to verify bounded virtual lists.",
        changedFiles: ["README.md"],
        verification: {
          status: "passed",
          summary: "Virtual list fixture is deterministic.",
        },
        completedAt: new Date(Date.now() - index * 60_000).toISOString(),
      });
      const extraEvidence = await request.post(`/api/sessions/${extraSession.session.id}/evidence`, {
        data: {
          kind: "test",
          reference: `virtual-list-${index}`,
          summary: "Virtual list fixture evidence.",
        },
      });
      expect(extraEvidence.ok()).toBeTruthy();
      const extraKnowledge = await postJson(request, "/api/knowledge", {
        projectRoot,
        idempotencyKey: `browser-regression-extra-knowledge-${process.pid}-${index}`,
        kind: "pattern",
        title: `Virtual list fixture knowledge ${index}`,
        body: "Additional fixture knowledge used to verify bounded virtual lists.",
        sessionId: extraSession.session.id,
        tags: ["e2e", "virtual-list"],
        references: ["apps/web/src/components/VirtualList.vue"],
      });
      expect(extraKnowledge.outcome).toBe("knowledge_recorded");
    }

    const synthesisRequest = await postJson<{ request: { id: string } }>(request, "/api/reports/synthesis-requests", {
      period: "week",
      date: reportDate,
      idempotencyKey: `browser-regression-report-${process.pid}`,
    });
    expect(synthesisRequest.outcome).toBe("report_synthesis_request");

    const sourceBlock = {
      title: "Browser validation",
      detail: "The regression fixture confirms the primary Work Intelligence views remain navigable.",
      sourceSessionIds: [sessionId],
    };
    const summaryPayload = {
      executiveSummary: "The primary Work Intelligence flows are available for browser validation.",
      themes: [sourceBlock],
      highlights: [sourceBlock],
      verification: [sourceBlock],
      comparison: [sourceBlock],
      risks: [],
      decisions: [sourceBlock],
      nextSteps: [sourceBlock],
      sourceSessionIds: [sessionId],
      generatedByAgent: "Playwright fixture",
      generatedByModel: "test-fixture",
    };
    const summary = await postJson(request, "/api/reports/summaries", {
      requestId: synthesisRequest.request.id,
      title: "Browser regression report",
      ...summaryPayload,
      promptVersion: "e2e-fixture-v1",
    });
    expect(summary.outcome).toBe("report_summary_saved");

    const newerRequest = await postJson<{ request: { id: string } }>(request, "/api/reports/synthesis-requests", {
      period: "week",
      date: reportDate,
      idempotencyKey: `browser-regression-report-v2-${process.pid}`,
    });
    expect(newerRequest.outcome).toBe("report_synthesis_request");
    const newerSummary = await postJson(request, "/api/reports/summaries", {
      requestId: newerRequest.request.id,
      title: "Browser regression report updated",
      ...summaryPayload,
      promptVersion: "e2e-fixture-v2",
    });
    expect(newerSummary.outcome).toBe("report_summary_saved");
  });

  test("filters outstanding nextSteps and supports source navigation and status transitions", async ({ page }) => {
    const primaryText = "Keep the UI regression suite green.";
    const otherText = "Check the other project filter.";
    const primaryItem = () => page.getByTestId("outstanding-item").filter({ hasText: primaryText });
    const selectStatus = async (label: string): Promise<void> => {
      await filterSelect(page, tt("common.status")).selectOption({ label: label });
    };

    await page.goto("/sessions");
    await page.getByRole("tab", { name: ttPattern("common.openItems") }).click();
    await expect(page).toHaveURL(/\/sessions\/outstanding$/);
    await expect(page.getByRole("heading", { name: tt("common.workHistory") }).first()).toBeVisible();
    // Other files write open items too, so neither fixture has to be on the first page of every project's.
    await expect(page.getByTestId("outstanding-item").first()).toBeVisible();

    await filterSelect(page, tt("common.project")).selectOption({ label: "Outstanding Filter Fixture" });
    await expect(page.getByTestId("outstanding-item").filter({ hasText: otherText })).toBeVisible();
    await expect(primaryItem()).toHaveCount(0);

    await filterSelect(page, tt("common.project")).selectOption({ label: "Browser Regression Fixture" });
    await expect(page).toHaveURL(new RegExp(`itemProject=${projectId}`));
    await expect(primaryItem()).toBeVisible();
    await expect(page.getByTestId("outstanding-item").filter({ hasText: otherText })).toHaveCount(0);

    // The row opens the item beside the list; its source Session and its actions are there.
    const reader = page.getByTestId("outstanding-reader");
    const inReader = async (name: string): Promise<void> => {
      await primaryItem().getByRole("button").first().click();
      await reader.getByRole("button", { name, exact: true }).click();
    };
    await inReader(tt("outstanding.readWholeSession", { title: "Browser regression fixture session" }));
    const sessionPanel = sessionPanelOf(page, tt("session.sessionDetails"));
    await expect(sessionPanel).toBeVisible();
    await expect(page).toHaveURL(new RegExp(`session=${sessionId}`));
    // Beside its list the record has no close button.
    await sessionPanel.press("Escape");
    await expect(sessionPanel).toBeHidden();

    await inReader(tt("outstanding.notNeededShort"));
    await expect(page.getByText(tt("outstanding.markedAsNoLongerNeeded"), { exact: true })).toBeVisible();
    await expect(primaryItem()).toHaveCount(0);
    // The button that was clicked is gone with its row, so focus must not fall back to the page.
    await expect.poll(() => page.evaluate(() => document.activeElement?.tagName)).not.toBe("BODY");
    await page.getByRole("button", { name: tt("common.undo"), exact: true }).click();
    await expect(page.getByText(tt("outstanding.undone", { count: 1 }), { exact: true })).toBeVisible();
    await expect(primaryItem()).toBeVisible();

    await inReader(tt("outstanding.markDoneAction"));
    await expect(page.getByText(tt("outstanding.markedAsDone"), { exact: true })).toBeVisible();
    await expect(primaryItem()).toHaveCount(0);
    await selectStatus(tt("common.completedStatus"));
    await expect(primaryItem()).toBeVisible();
    await expect(primaryItem().getByRole("img", { name: tt("common.completedStatus") })).toBeVisible();
    await inReader(tt("outstanding.reopen"));
    await expect(page.getByText(tt("outstanding.openItemReopened"), { exact: true }).last()).toBeVisible();
    await expect(primaryItem()).toHaveCount(0);

    await selectStatus(tt("outstanding.notDone"));
    await expect(primaryItem()).toBeVisible();
    await inReader(tt("outstanding.notNeededShort"));
    await expect(page.getByText(tt("outstanding.markedAsNoLongerNeeded"), { exact: true })).toBeVisible();
    await expect(primaryItem()).toHaveCount(0);
    await selectStatus(tt("common.noLongerNeeded"));
    await expect(primaryItem()).toBeVisible();
    await inReader(tt("outstanding.reopen"));
    await expect(page.getByText(tt("outstanding.openItemReopened"), { exact: true }).last()).toBeVisible();
    await expect(primaryItem()).toHaveCount(0);
    await selectStatus(tt("outstanding.notDone"));
    await expect(primaryItem()).toBeVisible();
  });

  test("batches at most 100 outstanding items and undoes the complete batch from a longer list", async ({
    page,
    request,
  }) => {
    await page.goto(`/sessions/outstanding?itemProject=${otherProjectId}&itemStatus=pending&itemRows=100`);
    await startSelecting(page);
    const listed = page.getByTestId("outstanding-shown");
    await expect(listed).toHaveText(tt("attention.shownOf", { shown: 100, count: 120 }));

    const toolbar = page.getByTestId("outstanding-batch-toolbar");
    const undo = page.getByRole("button", { name: tt("common.undo"), exact: true }).last();
    const selectCurrentPage = page.getByRole("checkbox", { name: tt("outstanding.selectAllOpenItemsOn") });
    await expect(toolbar).toBeHidden();
    await selectCurrentPage.check();
    await expect(toolbar).toBeVisible();
    await expect(toolbar).toContainText(tt("outstanding.selectedPage", { count: 100 }));
    await toolbar.getByRole("button", { name: tt("outstanding.markDone"), exact: true }).click();

    await expect(page.getByText(tt("outstanding.updatedOpenItems", { length: 100 }), { exact: true })).toBeVisible();
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "completed")).toBe(100);
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "pending")).toBe(20);
    await expect(toolbar).toBeHidden();
    await expect(selectCurrentPage).not.toBeChecked();

    await filterSelect(page, tt("common.status")).selectOption({ label: tt("common.completedStatus") });
    await expect(selectCurrentPage).toBeHidden();
    await filterSelect(page, tt("common.status")).selectOption({ label: tt("outstanding.notDone") });
    await startSelecting(page);

    // The status filter started the list over, and the 20 left are all of it.
    await expect(listed).toHaveText(tt("attention.shownOf", { shown: 20, count: 20 }));
    const toastBox = await page.locator(".ui-toast-host").boundingBox();
    const footBox = await listed.boundingBox();
    // The foot ends the list column and toasts sit at the other side: they share height, never an area.
    expect(
      toastBox!.y + toastBox!.height <= footBox!.y ||
        toastBox!.x >= footBox!.x + footBox!.width ||
        toastBox!.x + toastBox!.width <= footBox!.x,
      JSON.stringify({ toastBox, footBox }),
    ).toBe(true);
    await undo.click();
    await expect(page.getByText(tt("outstanding.undone", { count: 100 }), { exact: true })).toBeVisible();
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "pending")).toBe(120);
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "completed")).toBe(0);
    // A fresh read after undo avoids selecting from a cached pre-undo page during SSE reconciliation.
    await page.reload();
    await expect(listed).toHaveText(tt("attention.shownOf", { shown: 50, count: 120 }));
    await startSelecting(page);

    await selectCurrentPage.check();
    // Same-page background refreshes must not erase selections while a user prepares a batch.
    // SSE may refresh again after visibilitychange; keep the fixture stable until both assertions finish.
    await page.route("**/api/outstanding-items?*", async (route) => {
      const response = await route.fetch();
      const body = (await response.json()) as { items: Array<{ sourceSessionTitle: string }> };
      for (const item of body.items) item.sourceSessionTitle = "Refreshed batch source";
      await route.fulfill({ response, json: body });
    });
    await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
    await expect(page.getByTestId("outstanding-item").first()).toContainText("Refreshed batch source");
    await expect(selectCurrentPage).toBeChecked();
    // A fixture fetch still on its way has nothing left to answer: the list is the real one from here.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    await toolbar.getByRole("button", { name: tt("outstanding.markNotNeeded"), exact: true }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(page.getByText(tt("outstanding.updatedOpenItems", { length: 50 }), { exact: true })).toBeVisible();
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "not_needed")).toBe(50);
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "pending")).toBe(70);

    await undo.click();
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "pending")).toBe(120);
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "not_needed")).toBe(0);
  });

  test("selects every matching open item, listed or not, applies it in chunks and undoes it from the toast", async ({
    page,
    request,
  }) => {
    await page.goto(`/sessions/outstanding?itemProject=${otherProjectId}&itemStatus=pending`);
    await startSelecting(page);
    await expect(page.getByTestId("outstanding-shown")).toHaveText(tt("attention.shownOf", { shown: 50, count: 120 }));

    const toolbar = page.getByTestId("outstanding-batch-toolbar");
    await page.getByRole("checkbox", { name: tt("outstanding.selectAllOpenItemsOn") }).check();
    await expect(toolbar).toContainText(tt("outstanding.selectedPage", { count: 50 }));
    await toolbar.getByRole("button", { name: tt("outstanding.selectAllMatching", { count: 120 }) }).click();
    await expect(toolbar).toContainText(tt("outstanding.selectedAll", { count: 120 }));
    await expect(toolbar.getByRole("button", { name: ttPattern("outstanding.selectAllMatching") })).toHaveCount(0);

    await page.getByTestId("outstanding-more").click();
    await expect.poll(() => new URL(page.url()).searchParams.get("itemRows")).toBe("100");
    await expect(toolbar).toContainText(tt("outstanding.selectedAll", { count: 120 }));
    await expect(page.getByRole("checkbox", { name: ttPattern("outstanding.selectOpenItem") }).first()).toBeChecked();

    await toolbar.getByRole("button", { name: tt("outstanding.markDone"), exact: true }).click();
    await expect(page.getByText(tt("outstanding.updatedOpenItems", { length: 120 }), { exact: true })).toBeVisible();
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "completed")).toBe(120);
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "pending")).toBe(0);
    await expect(toolbar).toBeHidden();

    await page
      .getByRole("button", { name: tt("common.undo"), exact: true })
      .last()
      .click();
    await expect(page.getByText(tt("outstanding.undone", { count: 120 }), { exact: true })).toBeVisible();
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "pending")).toBe(120);
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "completed")).toBe(0);
  });

  test("skips items that changed elsewhere, still updates the rest, and undoes only what it changed", async ({
    page,
    request,
  }) => {
    // Without live updates the screen keeps showing what it read.
    await page.route("**/api/events", (route) => route.abort());
    await page.goto(`/sessions/outstanding?itemProject=${otherProjectId}&itemStatus=pending`);
    await startSelecting(page);
    const checkboxes = page.getByRole("checkbox", { name: ttPattern("outstanding.selectOpenItem") });
    for (const index of [0, 1, 2]) await checkboxes.nth(index).check();
    const toolbar = page.getByTestId("outstanding-batch-toolbar");
    await expect(toolbar).toContainText(tt("outstanding.selectedCount", { count: 3 }));

    const changed = page.getByTestId("outstanding-item").first();
    const text = await changed.locator("[title]").first().getAttribute("title");
    const url = `/api/outstanding-items/${await changed.getAttribute("data-item-id")}`;
    for (const status of ["completed", "pending"])
      expect((await request.patch(url, { data: { status } })).ok()).toBe(true);
    await toolbar.getByRole("button", { name: tt("outstanding.markDone"), exact: true }).click();

    await expect(
      page.getByText(tt("outstanding.updatedAndSkipped", { updated: 2, skipped: 1 }), { exact: true }),
    ).toBeVisible();
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "completed")).toBe(2);
    const notice = page.getByTestId("outstanding-items-changed");
    await expect(notice).toContainText(tt("outstanding.changedSinceShown", { count: 1 }));
    await expect(notice.getByRole("listitem")).toHaveText([
      tt("outstanding.changedItem", { text: text!, status: tt("outstanding.notDone") }),
    ]);
    await expect(toolbar).toHaveCount(0);

    await page.getByRole("button", { name: tt("common.undo"), exact: true }).click();
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "completed")).toBe(0);
    await expect.poll(() => getOutstandingItemTotal(request, otherProjectId, "pending")).toBe(120);
  });

  test("keeps outstanding batch selection as more rows load and clears it for another project", async ({ page }) => {
    await page.goto(`/sessions/outstanding?itemProject=${otherProjectId}&itemStatus=pending`);
    await startSelecting(page);
    const selectCurrentPage = page.getByRole("checkbox", { name: tt("outstanding.selectAllOpenItemsOn") });
    const itemCheckboxes = page.getByRole("checkbox", { name: ttPattern("outstanding.selectOpenItem") });
    const toolbar = page.getByTestId("outstanding-batch-toolbar");

    await expect(toolbar).toBeHidden();
    await itemCheckboxes.first().check();
    await expect(toolbar).toBeVisible();
    await expect(toolbar).toContainText(tt("outstanding.selectedCount", { count: 1 }));
    await page.getByTestId("outstanding-more").click();
    await expect(page.getByTestId("outstanding-shown")).toHaveText(tt("attention.shownOf", { shown: 100, count: 120 }));
    await expect(toolbar).toContainText(tt("outstanding.selectedCount", { count: 1 }));
    await page.getByRole("list", { name: tt("outstanding.openItemsList") }).evaluate((list) => (list.scrollTop = 0));
    await expect(itemCheckboxes.first()).toBeChecked();

    await filterSelect(page, tt("common.project")).selectOption({ label: "Browser Regression Fixture" });
    await expect.poll(() => new URL(page.url()).searchParams.get("itemProject")).toBe(projectId);
    await expect(selectCurrentPage).not.toBeChecked();
    await expect(itemCheckboxes.first()).not.toBeChecked();
    await expect(toolbar).toBeHidden();
  });

  test("shows the pending open items count in the tab before the list is opened", async ({ page, request }) => {
    const total = await getPendingOutstandingTotal(request);
    await page.goto("/sessions");

    await expect(page.getByRole("tab", { name: ttPattern("common.openItems") })).toContainText(wholeNumber(total));
    // Open items is a tab of History in the navigation, so History stays current.
    const entry = page.getByTestId("nav-sessions");
    await expect(entry).toHaveClass(/is-active/);
    await page.getByRole("tab", { name: ttPattern("common.openItems") }).click();
    await expect(page).toHaveURL(/\/sessions\/outstanding$/);
    await expect(entry).toHaveClass(/is-active/);
    await expect(page.getByTestId("nav-outstanding")).toHaveCount(0);
  });

  test("syncs outstanding source Session date filters to the URL and API across reloads", async ({ page }) => {
    const requestedRanges: Array<{ from: string | null; to: string | null }> = [];
    page.on("request", (request) => {
      const url = new URL(request.url());
      const isList = url.pathname === "/api/outstanding-items" && url.searchParams.get("pageSize") !== "1";
      // The total on the tab is asked with a page of one, and never for a range.
      if (request.method() === "GET" && isList) {
        requestedRanges.push({ from: url.searchParams.get("from"), to: url.searchParams.get("to") });
      }
    });

    await page.goto(`/sessions/outstanding?itemProject=${projectId}&itemStatus=pending`);
    await startSelecting(page);
    const dateFilter = page.getByRole("button", { name: tt("outstanding.sourceSessionDate"), exact: true });
    await expect(dateFilter).toBeVisible();
    const firstItemCheckbox = page.getByRole("checkbox", { name: ttPattern("outstanding.selectOpenItem") }).first();
    // Initial query refreshes can briefly disable the checkbox between pointer events.
    await expect(async () => {
      await firstItemCheckbox.check();
      await expect(firstItemCheckbox).toBeChecked();
    }).toPass({ timeout: 8000 });

    await dateFilter.click();
    await page.getByRole("button", { name: tt("common.today"), exact: true }).click();
    await expect.poll(() => new URL(page.url()).searchParams.get("itemFrom")).toBe(reportDate);
    await expect.poll(() => new URL(page.url()).searchParams.get("itemTo")).toBe(reportDate);
    await expect.poll(() => requestedRanges[requestedRanges.length - 1]).toEqual({ from: reportDate, to: reportDate });
    await expect(page.getByRole("checkbox", { name: tt("outstanding.selectAllOpenItemsOn") })).not.toBeChecked();
    await expect(firstItemCheckbox).not.toBeChecked();

    const requestsBeforeReload = requestedRanges.length;
    await page.reload();
    await expect.poll(() => requestedRanges.length).toBeGreaterThan(requestsBeforeReload);
    await expect.poll(() => new URL(page.url()).searchParams.get("itemFrom")).toBe(reportDate);
    await expect.poll(() => new URL(page.url()).searchParams.get("itemTo")).toBe(reportDate);
    await expect.poll(() => requestedRanges[requestedRanges.length - 1]).toEqual({ from: reportDate, to: reportDate });
    await expect(page.getByRole("button", { name: tt("common.today"), exact: true })).toBeVisible();
  });

  test("keeps the outstanding-items list bounded and overflow-free at desktop, tablet, and mobile widths", async ({
    page,
  }, testInfo) => {
    for (const width of [1440, 960, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/sessions/outstanding?itemProject=${otherProjectId}&itemStatus=pending&itemRows=100`);
      await startSelecting(page);
      await expect(page.getByRole("checkbox", { name: tt("outstanding.selectAllOpenItemsOn") })).toBeVisible();
      await expect(page.getByTestId("outstanding-batch-toolbar")).toBeHidden();
      if (width < 640) {
        const rows = page.getByTestId("outstanding-item");
        await expect(rows).toHaveCount(100);
        await expect(page.getByRole("list", { name: tt("outstanding.openItemsList") })).toHaveCount(0);
        const row = (await rows.first().boundingBox())!;
        expect(row.height).toBeLessThan(130);
        await page.screenshot({ path: testInfo.outputPath(`outstanding-items-${width}.png`) });
        await expectNoHorizontalOverflow(page);
        continue;
      }
      const list = await expectBoundedVirtualList(page, tt("outstanding.openItemsList"));
      await expect(list.getByRole("listitem").first()).toBeVisible();
      const rowHeight = (await list.getByTestId("outstanding-item").first().boundingBox())!.height;
      expect(rowHeight).toBeLessThan(70);
      await page.screenshot({ path: testInfo.outputPath(`outstanding-items-${width}.png`) });
      await expectUserScrollsListInternally(page, tt("outstanding.openItemsList"));
      await expectNoHorizontalOverflow(page);
    }
  });

  test("shows outstanding-item loading, empty, and error states", async ({ page }) => {
    await page.goto(`/sessions/outstanding?itemProject=${projectId}&itemStatus=completed`);
    await expect(page.getByTestId("outstanding-items-empty")).toBeVisible();
    await expect(page.getByTestId("outstanding-items-empty")).toContainText(
      tt("outstanding.noItemsRightNow", { value: tt("common.completedStatus") }),
    );

    // The list stays unanswered until its loading state has been seen, however late the page draws it.
    let loadingSeen = (): void => undefined;
    const seen = new Promise<void>((resolve) => (loadingSeen = resolve));
    await page.route("**/api/outstanding-items?*", async (route) => {
      await seen;
      await route.continue();
    });
    await page.goto(`/sessions/outstanding?itemProject=${projectId}&itemStatus=pending`);
    await expect(page.getByTestId("outstanding-items-loading")).toBeVisible();
    loadingSeen();
    await expect(
      page.getByTestId("outstanding-item").filter({ hasText: "Keep the UI regression suite green." }),
    ).toBeVisible();
    // A refetch still on its way to its continue() has nothing left to answer.
    await page.unrouteAll({ behavior: "ignoreErrors" });

    await page.route("**/api/outstanding-items*", async (route) => {
      await route.fulfill({
        status: 503,
        contentType: "application/json",
        body: JSON.stringify({ error: "The fixture API is unavailable.", code: "service_unavailable" }),
      });
    });
    await page.goto(`/sessions/outstanding?itemProject=${projectId}&itemStatus=completed&itemRows=100`);
    await expect(page.getByTestId("outstanding-items-error")).toContainText(
      tt("format.theServiceIsTemporarilyUnavailable"),
    );
    await expect(
      page.getByTestId("outstanding-items-error").getByRole("button", { name: tt("common.retry") }),
    ).toBeVisible();
  });

  test("reviews Agent decisions and promotes one with its source Session linked", async ({ page }) => {
    await page.goto("/reports/risks");
    const reportDecisions = page.getByTestId("report-agent-autonomous-decisions");
    await expect(reportDecisions).toContainText(tt("reports.decisionsAwaitingYou"));
    await expect(reportDecisions).toContainText("Confirm this Agent choice in the Web review queue.");
    await expect(reportDecisions).toContainText("Promote this Agent choice into Knowledge.");
    await expect(reportDecisions).toContainText("Reject this Agent choice in the Web review queue.");

    await page.goto("/knowledge/decisions");
    const panel = page.getByTestId("agent-decision-review");
    const decision = (text: string) => panel.getByTestId("agent-decision-item").filter({ hasText: text });
    const reader = page.getByTestId("agent-decision-reader");
    // Design change: a row opens the decision beside the list, where its source and actions are.
    const open = async (text: string) => {
      await decision(text).getByRole("button").click();
      await expect(reader).toContainText(text);
    };

    await open("Promote this Agent choice into Knowledge.");
    await reader.getByRole("button", { name: "Browser regression fixture session" }).click();
    const sessionPanel = sessionPanelOf(page, tt("session.sessionDetails"));
    const sessionDecisions = sessionPanel.getByTestId("session-decision");
    await expect(sessionDecisions.filter({ hasText: tt("session.agentSOwnChoice") })).toHaveCount(3);
    await expect(sessionDecisions.filter({ hasText: tt("session.sourceNotMarked") })).toHaveCount(1);
    await sessionPanel.press("Escape");
    await expect(sessionPanel).toBeHidden();

    const confirmed = decision("Confirm this Agent choice in the Web review queue.");
    await expect(confirmed).toBeVisible();
    await open("Confirm this Agent choice in the Web review queue.");
    await reader.getByRole("button", { name: tt("common.confirm") }).click();
    await expect(confirmed).toHaveCount(0);

    const promoted = decision("Promote this Agent choice into Knowledge.");
    await expect(promoted).toBeVisible();
    await open("Promote this Agent choice into Knowledge.");
    await reader.getByRole("button", { name: tt("knowledge.turnIntoKnowledge") }).click();
    const dialog = page.getByRole("dialog", { name: tt("knowledge.turnAgentDecisionIntoKnowledge") });
    await expect(dialog).toBeVisible();
    await expect(dialog.getByLabel(tt("knowledge.title"))).toHaveValue("");
    await expect(dialog.getByLabel(tt("common.body"))).toHaveValue("Promote this Agent choice into Knowledge.");
    await expect(dialog.getByLabel(tt("common.body"))).toBeFocused();
    await expect(dialog.getByLabel(tt("knowledge.tags"))).toHaveValue("");
    await dialog.getByLabel(tt("knowledge.title")).fill("E2E promoted Agent decision");
    await dialog.getByLabel(tt("common.body")).fill("This decision is promoted with its source Session.");
    await dialog.getByRole("button", { name: tt("knowledge.createAndLinkKnowledge") }).click();
    await expect(dialog).toBeHidden();
    await expect(promoted).toHaveCount(0);

    const rejected = decision("Reject this Agent choice in the Web review queue.");
    await expect(rejected).toBeVisible();
    await open("Reject this Agent choice in the Web review queue.");
    await reader.getByRole("button", { name: tt("knowledge.overturnDecision") }).click();
    await page
      .getByRole("dialog", { name: tt("knowledge.rejectDecisionsTitle", { count: 1 }) })
      .getByRole("button", { name: tt("knowledge.overturnDecision") })
      .click();
    await expect(rejected).toHaveCount(0);

    const reviewed = withAgentStore((store) => store.getSessionDetail(sessionId)?.decisions ?? []);
    expect(reviewed.find((item) => item.text.startsWith("Confirm"))).toMatchObject({ reviewStatus: "confirmed" });
    expect(reviewed.find((item) => item.text.startsWith("Promote"))).toMatchObject({
      reviewStatus: "promoted",
      knowledgeId: expect.any(String),
    });
    expect(reviewed.find((item) => item.text.startsWith("Reject"))).toMatchObject({ reviewStatus: "rejected" });
    const promotedKnowledgeId = reviewed.find((item) => item.reviewStatus === "promoted")?.knowledgeId;
    expect(promotedKnowledgeId).toBeTruthy();
    const promotedKnowledge = withAgentStore((store) =>
      store.searchKnowledge({ projectRoot, query: "E2E promoted Agent decision", limit: 10 }),
    );
    expect(promotedKnowledge).toMatchObject({ outcome: "knowledge", items: [{ sessionId }] });
  });

  test("asks an Agent to review a project, lists what it processed, and overturns a verdict", async ({ page }) => {
    const reviewSession = withAgentStore((store) => {
      const finalized = store.finalizeSession({
        projectRoot,
        idempotencyKey: `e2e-agent-review-${process.pid}`,
        title: "E2E Agent review source",
        summary: "Two Agent choices wait for review.",
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [
            { text: "E2E review: keep the retry budget small.", origin: "agent_autonomous" },
            { text: "E2E review: skip the flaky benchmark.", origin: "agent_autonomous" },
          ],
          verification: [],
          nextSteps: [],
        },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (finalized.outcome !== "finalized") throw new Error(`Expected a finalized Session, got ${finalized.outcome}.`);
      return finalized.session.id;
    });

    await page.goto("/knowledge/decisions");
    // Design change: asking for a review is a row under the list, opened beside it.
    await page
      .getByTestId("knowledge-pending")
      .getByRole("button", { name: tt("knowledge.askReviewRow") })
      .click();
    const box = page.getByTestId("agent-review-request");
    const projectName = "Browser Regression Fixture";
    const ask = box.getByRole("button", { name: tt("knowledge.agentReviewAskProjectLabel", { project: projectName }) });
    await expect(ask).toBeEnabled();
    await expect(box).toContainText(ttPattern("knowledge.agentReviewPendingCounts", { decisionCount: 2 }));
    await ask.click();

    const openRequest = box.getByTestId("agent-review-open-request").filter({ hasText: projectName });
    await expect(openRequest).toContainText(tt("status.agentReviewPending"));
    await expect(box).toContainText(tt("knowledge.agentReviewCommand"));
    await expect(box.getByRole("button", { name: tt("common.copyAgentInstruction") })).toBeVisible();
    await expect(
      openRequest.getByRole("button", { name: tt("knowledge.agentReviewCancelLabel", { project: projectName }) }),
    ).toBeVisible();
    await expect(ask).toHaveCount(0);

    await filterSelect(box, tt("common.project")).selectOption({ label: projectName });
    const status = page.getByTestId("agent-review-request-status");
    await expect(status).toContainText(tt("status.agentReviewPending"));
    await expect(status).toContainText(tt("knowledge.agentReviewOpenMessage"));
    const filteredAsk = box.getByRole("button", {
      name: ttPattern("knowledge.agentReviewAskProject", { project: projectName }),
    });
    await expect(filteredAsk).toBeDisabled();
    await expect(filteredAsk).toHaveAttribute("title", tt("knowledge.agentReviewReasonOpen"));

    const decisionId = withAgentStore((store) => {
      const context = store.getAgentReviewContext({ projectRoot });
      if (context.outcome !== "agent_review_context") throw new Error(`Expected context, got ${context.outcome}.`);
      const item = context.items.find((entry) => entry.text?.startsWith("E2E review: keep"));
      if (!item) throw new Error("Expected the review fixture decision in the snapshot.");
      const submitted = store.submitAgentReviewVerdicts({
        requestId: context.request.id,
        idempotencyKey: `e2e-agent-review-submit-${process.pid}`,
        verdicts: [
          {
            itemKind: "decision",
            itemId: item.id,
            seen: item.seen!,
            verdict: "confirm",
            reason: "The Session shows the budget held.",
          },
        ],
        complete: true,
      });
      expect(submitted.outcome).toBe("agent_review_verdicts_submitted");
      return item.id;
    });
    expect(reviewSession).toBeTruthy();

    await expect(status).toContainText(tt("status.agentReviewCompleted"), { timeout: 15_000 });
    await expect(status).toContainText(ttPattern("knowledge.agentReviewTotals", { applied: 1, skipped: 0 }));
    await expect(status).toContainText(tt("knowledge.agentReviewDoneMessage"));
    await expect(status.getByRole("button", { name: tt("common.copyAgentInstruction") })).toHaveCount(0);

    const panel = page.getByTestId("agent-decision-review");
    await expect(panel.getByTestId("agent-decision-item").filter({ hasText: "E2E review: keep" })).toHaveCount(0);
    // Design change: one switch above the list covers every group.
    await page.getByRole("radio", { name: tt("knowledge.reviewFilterAgent") }).click();
    const processed = panel.getByTestId("agent-decision-item").filter({ hasText: "E2E review: keep" });
    await expect(processed).toContainText("The Session shows the budget held.");
    await processed.getByRole("button").click();
    const reader = page.getByTestId("agent-decision-reader");
    await expect(reader).toContainText("The Session shows the budget held.");
    await expect(reader.getByRole("button", { name: tt("knowledge.more") })).toHaveCount(0);

    await reader.getByRole("button", { name: tt("knowledge.overturn") }).click();
    await page
      .getByRole("dialog")
      .getByRole("button", { name: tt("knowledge.overturn") })
      .click();
    await expect(processed).toHaveCount(0);

    await page.getByRole("radio", { name: tt("knowledge.reviewFilterPending") }).click();
    const back = panel.getByTestId("agent-decision-item").filter({ hasText: "E2E review: keep" });
    await expect(back).toBeVisible();
    const confirmReject = () =>
      page
        .getByRole("dialog", { name: tt("knowledge.rejectDecisionsTitle", { count: 1 }) })
        .getByRole("button", { name: tt("knowledge.overturnDecision") })
        .click();
    await back.getByRole("button").click();
    await expect(reader).toContainText("E2E review: keep");
    await reader.getByRole("button", { name: tt("knowledge.overturnDecision") }).click();
    await confirmReject();
    await expect(back).toHaveCount(0);
    const rest = panel.getByTestId("agent-decision-item").filter({ hasText: "E2E review: skip" });
    await rest.getByRole("button").click();
    await expect(reader).toContainText("E2E review: skip");
    await reader.getByRole("button", { name: tt("knowledge.overturnDecision") }).click();
    await confirmReject();
    await expect(rest).toHaveCount(0);
    expect(decisionId).toBeTruthy();
  });

  test("shows a standing Knowledge page with its sources and keeps a manual edit as a new version", async ({
    page,
  }) => {
    const reviewSourceId = withAgentStore((store) => {
      const finalized = store.finalizeSession({
        projectRoot,
        idempotencyKey: `e2e-knowledge-review-source-${process.pid}`,
        title: "E2E cited source that changes",
        summary: "The page cites this source before it is voided and restored.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (finalized.outcome !== "finalized") throw new Error("Expected the cited fixture Session to finalize.");
      return finalized.session.id;
    });
    const saved = withAgentStore((store) => {
      store.requestKnowledgePageUpdate({ projectRoot, slug: "pitfalls" });
      return saveKnowledgePageAfterReading(store, {
        projectRoot,
        slug: "pitfalls",
        idempotencyKey: `e2e-knowledge-page-${process.pid}`,
        sections: [
          {
            heading: "E2E build order",
            content: "Build the shared packages first.",
            sourceSessionIds: [reviewSourceId],
          },
          { heading: "E2E unknowns", content: "資料不足", sourceSessionIds: [] },
        ],
      });
    });
    expect(saved).toMatchObject({ outcome: "knowledge_page_saved", page: { version: 1 } });

    await page.waitForTimeout(5);
    withAgentStore((store) =>
      store.setSessionVoid({
        sessionId: reviewSourceId,
        voided: true,
        reason: "E2E source review fixture.",
      }),
    );

    await page.goto("/knowledge/pages");
    const row = page.getByTestId("knowledge-page-row").filter({ hasText: "常見陷阱" });
    // Design change: a row names the most pressing state; the reader states the rest.
    await expect(row).toContainText(tt("knowledge.sourcesNeedChecking"));
    await row.getByRole("button").click();
    const panel = page.getByTestId("knowledge-page-reader");
    // Design change: an up-to-date page wears no label.
    await expect(panel).not.toContainText(tt("common.upToDate"));
    await expect(panel).toContainText("E2E build order");
    await expect(panel).toContainText("Build the shared packages first.");
    await expect(panel).toContainText(tt("status.theSourceSessionWasVoided"));
    await expect(panel.getByRole("button", { name: "E2E cited source that changes" }).first()).toBeVisible();

    withAgentStore((store) => store.setSessionVoid({ sessionId: reviewSourceId, voided: false }));
    await page.reload();
    await expect(page.getByTestId("knowledge-page-reader")).toBeVisible();
    // Design change: the reader stays beside the list; Escape puts focus back on the page's row.
    await page.keyboard.press("Escape");
    const restoredRow = page.getByTestId("knowledge-page-row").filter({ hasText: "常見陷阱" });
    await expect(restoredRow.getByRole("button")).toBeFocused();
    await expect(restoredRow).toContainText(tt("knowledge.sourcesNeedChecking"));
    await restoredRow.getByRole("button").click();
    const restoredPanel = page.getByTestId("knowledge-page-reader");
    await expect(restoredPanel).toContainText(tt("status.theSourceSessionWasRestored"));

    await restoredPanel.getByRole("button", { name: tt("knowledge.editedByHand") }).click();
    const editor = page.getByRole("dialog", { name: tt("knowledge.editKnowledgePage") });
    await editor.getByLabel(tt("common.body")).first().fill("Build the shared packages first, then the apps.");
    await editor.getByRole("button", { name: tt("knowledge.saveNewVersion") }).click();
    await expect(editor).toBeHidden();
    await expect(restoredPanel).toContainText("Build the shared packages first, then the apps.");
    // Design change: the versions stand in the right column, under the toast until it is dismissed.
    await page.getByRole("button", { name: tt("ui.dismissNotification") }).click();
    await openVersions(restoredPanel);
    await expect(
      versionsOf(restoredPanel).getByRole("button", {
        name: nameStartingWith(tt("knowledge.version", { version: 2 })),
      }),
    ).toBeVisible();
    await expect(restoredPanel.getByText(tt("knowledge.pageSourcesChanged"))).toHaveCount(0);
    await versionsOf(restoredPanel)
      .getByRole("button", { name: nameStartingWith(tt("knowledge.version", { version: 1 })) })
      .click();
    await expect(restoredPanel).toContainText(tt("knowledge.viewingVersion", { shownVersion: 1 }));
    await expect(restoredPanel).toContainText("Build the shared packages first.");
  });

  test("keeps both edits when two tabs change different sections of one Knowledge page", async ({ page, request }) => {
    const slug = `e2e-two-tabs-${process.pid}`;
    const saved = withAgentStore((store) => {
      store.requestKnowledgePageUpdate({ projectRoot, slug, title: "E2E two tabs page", question: "Two editors?" });
      return saveKnowledgePageAfterReading(store, {
        projectRoot,
        slug,
        idempotencyKey: `e2e-two-tabs-page-${process.pid}`,
        sections: [
          { heading: "Tab one part", content: "First part before the edits.", sourceSessionIds: [sessionId] },
          { heading: "Tab two part", content: "Second part before the edits.", sourceSessionIds: [sessionId] },
        ],
      });
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the two-tab page to save.");

    async function openEditor(tab: Page): Promise<Locator> {
      await tab.goto("/knowledge/pages");
      const row = tab.getByTestId("knowledge-page-row").filter({ hasText: "E2E two tabs page" });
      await row.getByRole("button").click();
      await tab
        .getByTestId("knowledge-page-reader")
        .getByRole("button", { name: tt("knowledge.editedByHand") })
        .click();
      return tab.getByRole("dialog", { name: tt("knowledge.editKnowledgePage") });
    }

    const otherTab = await page.context().newPage();
    const editorA = await openEditor(page);
    const editorB = await openEditor(otherTab);

    await editorA.getByLabel(tt("common.body"), { exact: true }).nth(0).fill("Edited in the first tab.");
    await editorA.getByRole("button", { name: tt("knowledge.saveNewVersion") }).click();
    await expect(editorA).toBeHidden();

    await editorB.getByLabel(tt("common.body"), { exact: true }).nth(1).fill("Edited in the second tab.");
    await editorB.getByRole("button", { name: tt("knowledge.saveNewVersion") }).click();
    await editorB.getByRole("button", { name: tt("knowledge.viewLatestVersion") }).click();
    await expect(editorB).toContainText(tt("knowledge.mergedOnVersion", { version: 2 }));
    await expect(editorB.getByLabel(tt("common.body"), { exact: true }).nth(0)).toHaveValue("Edited in the first tab.");
    await expect(editorB.getByLabel(tt("common.body"), { exact: true }).nth(1)).toHaveValue(
      "Edited in the second tab.",
    );
    await editorB.getByRole("button", { name: tt("knowledge.saveNewVersion") }).click();
    await expect(editorB).toBeHidden();

    expect(await newestPageVersion(request, saved.page.id)).toMatchObject({
      versionCount: 3,
      version: {
        version: 3,
        sections: [{ content: "Edited in the first tab." }, { content: "Edited in the second tab." }],
      },
    });
    await otherTab.close();
  });

  test("ignores a slow latest-version response that arrives after the editor was cancelled and reopened", async ({
    page,
    request,
  }) => {
    const slug = `e2e-stale-latest-${process.pid}`;
    const saved = withAgentStore((store) => {
      store.requestKnowledgePageUpdate({ projectRoot, slug, title: "E2E stale latest page", question: "Slow latest?" });
      return saveKnowledgePageAfterReading(store, {
        projectRoot,
        slug,
        idempotencyKey: `e2e-stale-latest-page-${process.pid}`,
        sections: [
          { heading: "Quay part", content: "Quay text v1.", sourceSessionIds: [sessionId] },
          { heading: "Tide part", content: "Tide text v1.", sourceSessionIds: [sessionId] },
        ],
      });
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the stale-latest page to save.");
    const pageId = saved.page.id;
    const sourceSessionIds = [sessionId];

    async function updateFromElsewhere(baseVersion: number, quay: string, tide: string): Promise<void> {
      const response = await request.patch(`/api/knowledge-pages/${pageId}`, {
        data: {
          baseVersion,
          sections: [
            { heading: "Quay part", content: quay, sourceSessionIds },
            { heading: "Tide part", content: tide, sourceSessionIds },
          ],
        },
      });
      expect(await response.json()).toMatchObject({
        outcome: "knowledge_page_updated",
        page: { version: baseVersion + 1 },
      });
    }

    let releaseLatest: () => void = () => undefined;
    const latestReleased = new Promise<void>((resolve) => {
      releaseLatest = resolve;
    });
    let heldSeen: () => void = () => undefined;
    const latestHeld = new Promise<void>((resolve) => {
      heldSeen = resolve;
    });
    // The editor alone asks for the one newest version; the open page behind it reads the whole list.
    const newestOnly = (url: URL) =>
      url.pathname === `/api/knowledge-pages/${pageId}/versions` && url.searchParams.get("limit") === "1";
    await page.route(
      newestOnly,
      async (route) => {
        // Capture version 2 now and deliver it only after the editor was reopened on version 3.
        const response = await route.fetch();
        heldSeen();
        await latestReleased;
        await route.fulfill({ response });
      },
      { times: 1 },
    );

    async function openEditor(): Promise<Locator> {
      const row = page.getByTestId("knowledge-page-row").filter({ hasText: "E2E stale latest page" });
      await row.getByRole("button").click();
      await page
        .getByTestId("knowledge-page-reader")
        .getByRole("button", { name: tt("knowledge.editedByHand"), exact: true })
        .click();
      return page.getByRole("dialog", { name: tt("knowledge.editKnowledgePage") });
    }
    const bodyOf = (editor: Locator, index: number): Locator =>
      editor.getByLabel(tt("common.body"), { exact: true }).nth(index);

    await page.goto("/knowledge/pages");
    const firstEditor = await openEditor();
    await updateFromElsewhere(1, "Quay text v1.", "Tide text v2 from elsewhere.");
    await bodyOf(firstEditor, 0).fill("Quay text edited in the first session.");
    await firstEditor.getByRole("button", { name: tt("knowledge.saveNewVersion") }).click();
    await firstEditor.getByRole("button", { name: tt("knowledge.viewLatestVersion") }).click();
    await latestHeld;
    await firstEditor.getByRole("button", { name: tt("common.cancel") }).click();
    await page.getByRole("button", { name: tt("presentation.discardButton"), exact: true }).click();
    await expect(firstEditor).toBeHidden();

    await updateFromElsewhere(2, "Quay text v3 from elsewhere.", "Tide text v2 from elsewhere.");
    // Let the page list go stale, then refocus the tab so the list refetches version 3.
    await page.waitForTimeout(5_200);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page
      .getByTestId("knowledge-page-reader")
      .getByRole("button", { name: tt("knowledge.editedByHand"), exact: true })
      .click();
    const secondEditor = page.getByRole("dialog", { name: tt("knowledge.editKnowledgePage") });
    await bodyOf(secondEditor, 1).fill("Tide text written in the reopened editor.");

    const answered = page.waitForResponse((response) => newestOnly(new URL(response.url())));
    releaseLatest();
    await answered;
    await page.waitForTimeout(300);
    await expect(secondEditor).not.toContainText(tt("knowledge.mergedOnVersion", { version: 2 }));
    await expect(bodyOf(secondEditor, 0)).toHaveValue("Quay text v3 from elsewhere.");
    await expect(bodyOf(secondEditor, 1)).toHaveValue("Tide text written in the reopened editor.");

    await secondEditor.getByRole("button", { name: tt("knowledge.saveNewVersion") }).click();
    await expect(secondEditor).toBeHidden();
    expect(await newestPageVersion(request, pageId)).toMatchObject({
      versionCount: 4,
      version: {
        version: 4,
        sections: [
          { content: "Quay text v3 from elsewhere." },
          { content: "Tide text written in the reopened editor." },
        ],
      },
    });
  });

  test("asks the Agent to update a Knowledge page, then shows it as requested with the command to say", async ({
    page,
    request,
  }) => {
    const slug = `e2e-handoff-${process.pid}`;
    withAgentStore((store) => {
      store.requestKnowledgePageUpdate({
        projectRoot,
        slug,
        title: "E2E handoff page",
        question: "What does the handoff page answer?",
      });
      const saved = saveKnowledgePageAfterReading(store, {
        projectRoot,
        slug,
        idempotencyKey: `e2e-handoff-page-${process.pid}`,
        sections: [{ heading: "Handoff", content: "資料不足", sourceSessionIds: [] }],
      });
      if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the handoff page to save.");
    });

    // The notice counts the listed pages, and other specs leave requests in their projects.
    await page.goto(`/knowledge/pages?project=${projectId}`);
    const row = page.getByTestId("knowledge-page-row").filter({ hasText: "E2E handoff page" });
    // The notice is also absent before the answer; the row shows the answer has been drawn.
    await expect(row).toBeVisible();
    await expect(page.getByTestId("knowledge-pages-handoff")).toHaveCount(0);
    // Design change: the request is made from the page's toolbar, not from its row.
    await row.getByRole("button").click();
    const reader = page.getByTestId("knowledge-page-reader");
    await reader.getByRole("button", { name: tt("knowledge.askAgentToUpdate"), exact: true }).click();

    // Design change: the notice is the page reader's own, as the reader is where the request is made.
    await expect(page.getByText(tt("knowledge.updateRequestedSayUpdateKnowledge"))).toBeVisible();
    const requested = reader.getByRole("button", { name: tt("knowledge.pageRequested"), exact: true });
    await expect(requested).toBeDisabled();
    await expect(requested).toHaveAttribute("title", tt("knowledge.pageRequestedReason"));
    await expect(reader.getByRole("button", { name: tt("knowledge.askAgentToUpdate"), exact: true })).toHaveCount(0);
    await expect(row).toContainText(tt("knowledge.updateRequested"));
    const handoff = page.getByTestId("knowledge-pages-handoff");
    await expect(handoff).toContainText(tt("knowledge.pagesCommand"));
    await expect(handoff.getByRole("button", { name: tt("common.copyAgentInstruction") })).toBeVisible();

    const listed = await request.get("/api/knowledge-pages", { params: { projectRoot } });
    const pages = ((await listed.json()) as { items: Array<{ id: string; slug: string }> }).items;
    const created = pages.find((item) => item.slug === slug);
    const counted = await request.get(`/api/knowledge-pages/${created?.id}/version-count`);
    const { versionCount } = (await counted.json()) as { versionCount: number };
    expect(
      (
        await request.delete(`/api/knowledge-pages/${created?.id}`, {
          data: { confirm: true, expectedVersionCount: versionCount },
        })
      ).ok(),
    ).toBeTruthy();
  });

  test("keeps an older Knowledge page version on screen while the page gains versions and the list refetches", async ({
    page,
    request,
  }) => {
    const slug = `e2e-many-versions-${process.pid}`;
    const saved = withAgentStore((store) => {
      store.requestKnowledgePageUpdate({ projectRoot, slug, title: "E2E many versions", question: "Which body?" });
      return saveKnowledgePageAfterReading(store, {
        projectRoot,
        slug,
        idempotencyKey: `e2e-many-versions-page-${process.pid}`,
        sections: [{ heading: "Body", content: "Body of version 1.", sourceSessionIds: [sessionId] }],
      });
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the many-versions page to save.");
    const pageId = saved.page.id;
    const update = async (version: number) => {
      const response = await request.patch(`/api/knowledge-pages/${pageId}`, {
        data: {
          baseVersion: version - 1,
          sections: [{ heading: "Body", content: `Body of version ${version}.`, sourceSessionIds: [sessionId] }],
        },
      });
      expect(response.ok()).toBeTruthy();
    };
    for (let version = 2; version <= 55; version += 1) await update(version);

    // #532: opening the page reads version summaries, never the text of versions nobody selected.
    const listBodies: string[] = [];
    page.on("response", async (response) => {
      if (new URL(response.url()).pathname === `/api/knowledge-pages/${pageId}/versions`)
        listBodies.push(await response.text());
    });
    await page.goto("/knowledge/pages");
    const row = page.getByTestId("knowledge-page-row").filter({ hasText: "E2E many versions" });
    await row.getByRole("button").click();
    const panel = page.getByTestId("knowledge-page-reader");
    await expect(panel).toContainText("Body of version 55.");
    await openVersions(panel);
    await expect.poll(() => listBodies.length).toBeGreaterThan(0);
    for (const body of listBodies) expect(body).not.toContain("Body of version");

    // #655: the first page lists the newest 50; the oldest come from the cursor.
    await versionsOf(panel).getByTestId("knowledge-page-versions-more").click();
    await versionsOf(panel)
      .getByRole("button", { name: nameStartingWith(tt("knowledge.version", { version: 1 })) })
      .click();
    await expect(panel).toContainText("Body of version 1.");
    await expect(panel).toContainText(tt("knowledge.viewingVersion", { shownVersion: 1 }));

    // Another client saves version 56, and the page list refetches slowly: the panel stays open on version 1 throughout.
    let releaseList: () => void = () => undefined;
    const listReleased = new Promise<void>((resolve) => {
      releaseList = resolve;
    });
    let listHeld = false;
    await page.route(
      (url) => url.pathname === "/api/knowledge-pages",
      async (route) => {
        listHeld = true;
        const response = await route.fetch();
        await listReleased;
        await route.fulfill({ response });
      },
    );
    await update(56);
    await page.waitForTimeout(5_200);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect.poll(() => listHeld).toBe(true);
    for (let check = 0; check < 5; check += 1) {
      await expect(panel).toBeVisible();
      await expect(panel).toContainText("Body of version 1.");
      await page.waitForTimeout(100);
    }
    releaseList();
    await expect(
      versionsOf(panel).getByRole("button", { name: nameStartingWith(tt("knowledge.version", { version: 56 })) }),
    ).toBeVisible();
    await expect(panel).toContainText("Body of version 1.");
    await expect(panel).not.toContainText("Body of version 56.");
    await page.unroute((url) => url.pathname === "/api/knowledge-pages");

    await panel.getByRole("button", { name: tt("knowledge.backToCurrentVersion") }).click();
    await expect(panel).toContainText("Body of version 56.");
  });

  test("compares any shown version with the one before it, also at the list's edge and after the list refetches", async ({
    page,
    request,
  }) => {
    const slug = `e2e-compare-edge-${process.pid}`;
    const saved = withAgentStore((store) => {
      store.requestKnowledgePageUpdate({ projectRoot, slug, title: "E2E compare edge", question: "Which body?" });
      return saveKnowledgePageAfterReading(store, {
        projectRoot,
        slug,
        idempotencyKey: `e2e-compare-edge-page-${process.pid}`,
        sections: [{ heading: "Body", content: "Body of version 1.", sourceSessionIds: [sessionId] }],
      });
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the compare-edge page to save.");
    const pageId = saved.page.id;
    const update = async (version: number) => {
      const response = await request.patch(`/api/knowledge-pages/${pageId}`, {
        data: {
          baseVersion: version - 1,
          sections: [{ heading: "Body", content: `Body of version ${version}.`, sourceSessionIds: [sessionId] }],
        },
      });
      expect(response.ok()).toBeTruthy();
    };
    for (let version = 2; version <= 51; version += 1) await update(version);

    await page.goto("/knowledge/pages");
    const row = page.getByTestId("knowledge-page-row").filter({ hasText: "E2E compare edge" });
    await row.getByRole("button").click();
    const panel = page.getByTestId("knowledge-page-reader");
    await expect(panel).toContainText("Body of version 51.");
    await openVersions(panel);
    const compare = panel.getByRole("button", { name: tt("knowledge.compareWithPrevious") });

    // The first page lists versions 51 to 2: version 2 is its last, and version 1 is not loaded.
    await versionsOf(panel)
      .getByRole("button", { name: nameStartingWith(tt("knowledge.version", { version: 2 })) })
      .click();
    await expect(panel).toContainText("Body of version 2.");
    await compare.click();
    await expect(panel.getByRole("button", { name: tt("knowledge.closeComparison") })).toBeVisible();
    await expect(panel).toContainText("Body of version 1.");
    await panel.getByRole("button", { name: tt("knowledge.closeComparison") }).click();

    // A version from "load older", then another client saves: the first page and the older page are read again.
    await versionsOf(panel).getByTestId("knowledge-page-versions-more").click();
    await versionsOf(panel)
      .getByRole("button", { name: nameStartingWith(tt("knowledge.version", { version: 1 })) })
      .click();
    await expect(panel).toContainText("Body of version 1.");
    // Design change: the button keeps its place and is off where no earlier version exists.
    await expect(compare).toBeDisabled();
    await versionsOf(panel)
      .getByRole("button", { name: nameStartingWith(tt("knowledge.version", { version: 2 })) })
      .click();
    await expect(panel).toContainText("Body of version 2.");
    await update(52);
    await page.waitForTimeout(5_200);
    await page.evaluate(() => {
      window.dispatchEvent(new Event("focus"));
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(
      versionsOf(panel).getByRole("button", { name: nameStartingWith(tt("knowledge.version", { version: 52 })) }),
    ).toBeVisible();
    // Design change: a refetch keeps what "load older" loaded, so the two oldest versions are still listed.
    for (const version of [2, 1]) {
      await expect(
        versionsOf(panel).getByRole("button", { name: nameStartingWith(tt("knowledge.version", { version })) }),
      ).toHaveCount(1);
    }
    await expect(panel).toContainText("Body of version 2.");
    await compare.click();
    await expect(panel).toContainText("Body of version 1.");
  });

  test("deletes a custom Knowledge page after confirming its versions and never offers it for a default page", async ({
    page,
  }) => {
    const slug = `e2e-retired-${process.pid}`;
    withAgentStore((store) => {
      store.requestKnowledgePageUpdate({
        projectRoot,
        slug,
        title: "E2E retired page",
        question: "Which retired topic did this page answer?",
      });
      const saved = saveKnowledgePageAfterReading(store, {
        projectRoot,
        slug,
        idempotencyKey: `e2e-retired-page-${process.pid}`,
        sections: [{ heading: "Retired topic", content: "資料不足", sourceSessionIds: [] }],
      });
      if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the custom page to save.");
    });

    await page.goto("/knowledge/pages");
    // The previous test wrote the default pitfalls page.
    const builtIn = page.getByTestId("knowledge-page-row").filter({ hasText: "常見陷阱" });
    await builtIn.getByRole("button").click();
    const panel = page.getByTestId("knowledge-page-reader");
    await expect(panel.getByRole("button", { name: tt("knowledge.askAgentToUpdate") })).toBeVisible();
    // Design change: deletion is an entry of the page's menu.
    const deletion = page.getByRole("menuitem", { name: tt("knowledge.deleteKnowledgePage") });
    await panel.getByRole("button", { name: tt("knowledge.more") }).click();
    await expect(page.getByRole("menuitem", { name: tt("knowledge.versionHistory") })).toBeVisible();
    await expect(deletion).toHaveCount(0);
    await page.keyboard.press("Escape");

    const row = page.getByTestId("knowledge-page-row").filter({ hasText: "E2E retired page" });
    await row.getByRole("button").click();
    await openVersions(panel);
    await expect(
      versionsOf(panel).getByRole("button", { name: nameStartingWith(tt("knowledge.version", { version: 1 })) }),
    ).toBeVisible();
    await panel.getByRole("button", { name: tt("knowledge.more") }).click();
    await deletion.click();
    const confirmation = page.getByRole("dialog", { name: tt("knowledge.deleteThisKnowledgePage") });
    await expect(confirmation).toContainText(ttPattern("knowledge.knowledgePageWillBeDeleted", { versionCount: 1 }));
    // The page's creation time stands behind its title.
    await expect(confirmation).toContainText(ttPattern("recordMark.at", { name: "E2E retired page" }));
    await confirmation.getByRole("button", { name: tt("knowledge.deleteKnowledgePage") }).click();

    await expect(confirmation).toBeHidden();
    await expect(row).toHaveCount(0);
    await expect(panel).not.toContainText("E2E retired page");
    const listed = withAgentStore((store) => store.listKnowledgePages({ projectRoot }));
    expect(listed.outcome === "knowledge_pages" && listed.items.map((item) => item.slug)).not.toContain(slug);
  });

  test("shows and filters new Knowledge page data separately from a required rewrite", async ({ page }) => {
    const { sourceSessionId, sourcedThrough } = withAgentStore((store) => {
      const finalize = (idempotencyKey: string, title: string, summary: string) => {
        const result = store.finalizeSession({
          projectRoot,
          idempotencyKey,
          title,
          summary,
          workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
          changedFiles: [],
          verification: { status: "passed" },
        });
        if (result.outcome !== "finalized") throw new Error("Expected the fixture Session to finalize.");
        return result.session.id;
      };
      const source = finalize(
        `e2e-c2-source-${process.pid}`,
        "E2E Knowledge page source",
        "The page's existing answer.",
      );
      store.requestKnowledgePageUpdate({
        projectRoot,
        slug: "c2-checkpoint",
        title: "E2E review checkpoint",
        question: "What has changed since the answer was saved?",
      });
      const saved = saveKnowledgePageAfterReading(store, {
        projectRoot,
        slug: "c2-checkpoint",
        idempotencyKey: `e2e-c2-page-${process.pid}`,
        sections: [{ heading: "Existing answer", content: "The page's existing answer.", sourceSessionIds: [source] }],
      });
      if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the C2 page to save.");
      if (!saved.page.sourcedThrough) throw new Error("Expected the saved page to record its source cutoff.");
      return { sourceSessionId: source, sourcedThrough: saved.page.sourcedThrough };
    });
    expect(sourceSessionId).toBeTruthy();

    // Keep the later Session strictly beyond the page's millisecond-precision source cutoff in fast CI runs.
    await expect.poll(() => Date.now()).toBeGreaterThan(Date.parse(sourcedThrough));
    const newSessionId = withAgentStore((store) => {
      const later = store.finalizeSession({
        projectRoot,
        idempotencyKey: `e2e-c2-new-data-${process.pid}`,
        title: "E2E unrelated new data",
        summary: "An unrelated Session to assess.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (later.outcome !== "finalized") throw new Error("Expected the new-data fixture Session to finalize.");
      return later.session.id;
    });

    await page.goto("/knowledge/pages");
    const row = page.getByTestId("knowledge-page-row").filter({ hasText: "E2E review checkpoint" });
    await expect(row).toContainText(tt("common.newDataAvailable"));
    // Design change: the counts and the checked-through time are beside the page, not on its row.
    await row.getByRole("button").click();
    const reader = page.getByTestId("knowledge-page-reader");
    const checkedThrough = page.locator(".record-facts:visible").getByTestId("knowledge-page-checked");
    await expect(reader).toContainText(ttPattern("knowledge.pageHasNewWork"));
    await expect(checkedThrough).toHaveAttribute("title", ttPattern("knowledge.checkedThroughValue"));
    await expect(checkedThrough).toHaveAttribute("datetime", sourcedThrough);

    await filterSelect(page, tt("common.status")).selectOption({ label: tt("common.newDataAvailable") });
    await expect(row).toBeVisible();

    const checked = withAgentStore((store) =>
      store.markKnowledgePageChecked({
        projectRoot,
        slug: "c2-checkpoint",
        throughSessionId: newSessionId,
        reviewToken: currentReviewToken(store, projectRoot, "c2-checkpoint"),
      }),
    );
    expect(checked).toMatchObject({ outcome: "knowledge_page_checked", page: { version: 1, status: "fresh" } });
    await page.reload();
    await filterSelect(page, tt("common.status")).selectOption({ label: tt("common.newDataAvailable") });
    await expect(page.getByTestId("knowledge-page-row").filter({ hasText: "E2E review checkpoint" })).toHaveCount(0);
    await filterSelect(page, tt("common.status")).selectOption({ label: tt("knowledge.allStatuses") });
    const checkedRow = page.getByTestId("knowledge-page-row").filter({ hasText: "E2E review checkpoint" });
    await checkedRow.getByRole("button").click();
    // Design change: an up-to-date page wears no label.
    await expect(reader).not.toContainText(tt("common.newDataAvailable"));
    await expect(reader).not.toContainText(tt("common.upToDate"));
    if (checked.outcome !== "knowledge_page_checked" || !checked.page.checkedThrough) {
      throw new Error("Expected the check cursor to expose its reviewed Session time.");
    }
    await expect(checkedThrough).toHaveAttribute("datetime", checked.page.checkedThrough.completedAt);
  });

  test("shows how often Sessions confirmed or contradicted Knowledge and links to them", async ({ page }) => {
    const title = `E2E evidence Knowledge ${process.pid}`;
    const confirmingTitle = `E2E confirming Session ${process.pid}`;
    withAgentStore((store) => {
      const recorded = store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: `e2e-evidence-knowledge-${process.pid}`,
          kind: "pattern",
          title,
          body: "Evidence counts come from Sessions that applied or contradicted this item.",
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected the evidence fixture Knowledge.");
      const finalized = store.finalizeSession({
        projectRoot,
        idempotencyKey: `e2e-evidence-session-${process.pid}`,
        title: confirmingTitle,
        summary: "Applied the evidence fixture Knowledge.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
        appliedKnowledgeIds: [recorded.knowledge.id],
      });
      if (finalized.outcome !== "finalized") throw new Error("Expected the evidence fixture Session.");
    });

    await page.goto(`/knowledge/list?q=${encodeURIComponent(title)}`);
    const row = page.getByTestId("knowledge-row").filter({ hasText: title });
    // Design change: the counts and the reports are part of the record beside the list, not of a history panel.
    await row.getByRole("button").click();
    // Design change: the counts are read in the record; the reports are folds of the column beside it.
    const panel = page.getByTestId("knowledge-reader");
    const reports = page.getByTestId("knowledge-record-history");
    await expect(panel.getByTestId("knowledge-trust")).toHaveText(
      tt("knowledge.trustUncontradictedByWork", { confirmed: 1 }),
    );
    await reports
      .locator("summary")
      .filter({ hasText: tt("knowledge.confirmationsAndContradictions") })
      .click();
    const feedback = reports.getByTestId("knowledge-feedback");
    await expect(feedback).toContainText(tt("knowledge.confirmedBySession"));
    await feedback.getByRole("button", { name: confirmingTitle }).click();
    await expect(sessionPanelOf(page, tt("session.sessionDetails"))).toContainText(confirmingTitle);
  });

  test("lists a withdrawn confirmation in the history as withdrawn and trusts only the standing one @cross-browser", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    const title = `E2E withdrawn confirmation Knowledge ${process.pid}`;
    withAgentStore((store) => {
      const recorded = store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: `e2e-withdrawn-knowledge-${process.pid}`,
          kind: "pattern",
          title,
          body: "A withdrawn confirmation stays in the history but counts for nothing.",
        },
        "agent",
      );
      if (recorded.outcome !== "knowledge_recorded") throw new Error("Expected the withdrawn fixture Knowledge.");
      const knowledgeId = recorded.knowledge.id;
      store.updateKnowledge({ projectRoot, knowledgeId, confirm: true }, "agent");
      const confirmedAt = store.getKnowledgeHistory({ projectRoot, knowledgeId });
      if (confirmedAt.outcome !== "knowledge_history" || !confirmedAt.knowledge.lastConfirmedAt) {
        throw new Error("Expected the manual confirmation.");
      }
      const service = (store as unknown as { knowledgeService: { withdrawConfirmation: Function } }).knowledgeService;
      const withdrawn = service.withdrawConfirmation(
        recorded.knowledge.projectId,
        knowledgeId,
        confirmedAt.knowledge.lastConfirmedAt,
      );
      if (!withdrawn?.withdrawn) throw new Error("Expected the confirmation to be withdrawn.");
      const finalized = store.finalizeSession({
        projectRoot,
        idempotencyKey: `e2e-withdrawn-session-${process.pid}`,
        title: `E2E withdrawn confirming Session ${process.pid}`,
        summary: "Applied the withdrawn fixture Knowledge.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        verification: { status: "passed" },
        appliedKnowledgeIds: [knowledgeId],
      });
      if (finalized.outcome !== "finalized") throw new Error("Expected the withdrawn fixture Session.");
    });

    await page.goto(`/knowledge/list?q=${encodeURIComponent(title)}`);
    const row = page.getByTestId("knowledge-row").filter({ hasText: title });
    // Design change: the counts and the reports are part of the record beside the list, not of a history panel.
    await row.getByRole("button").click();
    // Design change: the counts are read in the record; the reports are folds of the column beside it.
    const panel = page.getByTestId("knowledge-reader");
    const reports = page.getByTestId("knowledge-record-history");
    await expect(panel.getByTestId("knowledge-trust")).toHaveText(
      tt("knowledge.trustUncontradictedByWork", { confirmed: 1 }),
    );
    await reports
      .locator("summary")
      .filter({ hasText: tt("knowledge.confirmationsAndContradictions") })
      .click();
    const entries = reports.getByTestId("knowledge-feedback").getByRole("listitem");
    await expect(entries).toHaveCount(2);
    // The counter is every row of the list (2); the trust above counts only the standing one.
    await expect(
      reports
        .locator("summary")
        .filter({ hasText: new RegExp(`${tt("knowledge.confirmationsAndContradictions")}\\s*2(?!\\d)`) }),
    ).toHaveCount(1);
    const withdrawn = entries.filter({ hasText: tt("knowledge.confirmationWithdrawn") });
    await expect(withdrawn).toHaveCount(1);
    await expect(withdrawn).toContainText(tt("knowledge.confirmedByHand"));
    await expect(withdrawn.locator("time")).toHaveCount(2);
    await expect(entries.filter({ hasText: tt("knowledge.confirmedBySession") })).not.toContainText(
      tt("knowledge.confirmationWithdrawn"),
    );
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  });

  test("lists hotspot files on the graph page and opens their Sessions", async ({ page }) => {
    await page.goto(`/graph/hotspots?project=${projectId}`);
    const hotspots = page.getByTestId("graph-hotspots");
    const readme = hotspots.getByTestId("hotspot").filter({ hasText: "README.md" });
    await expect(readme).toContainText(ttPattern("graph.changeCount"));
    await readme.getByRole("button").click();
    await expect(hotspots.getByTestId("hotspot-detail")).toContainText(tt("graph.verificationPassed"));
    await expect(
      hotspots.getByTestId("hotspot-recent").getByRole("heading", { name: tt("graph.lastFive") }),
    ).toBeVisible();
    const read = hotspots
      .getByTestId("hotspot-recent")
      .getByRole("button", { name: "Browser regression fixture session" });
    await read.click();
    await expect(sessionPanelOf(page, tt("session.sessionDetails"))).toBeVisible();
    await page.keyboard.press("Escape");

    await page.getByRole("tab", { name: tt("threads.tab") }).click();
    await expect(page).toHaveURL(/\/graph(\?|$)/);
  });

  test("serves the production Web UI and API from one origin @cross-browser", async ({ page }) => {
    const response = await page.goto("/dashboard");
    expect(response?.status()).toBe(200);
    await expect(page.getByRole("heading", { name: todayHeading })).toBeVisible();

    const policy = response?.headers()["content-security-policy"] ?? "";
    expect(policy).toContain("script-src 'self'");
    expect(policy).not.toContain("unsafe-eval");

    const health = await page.request.get("/api/health");
    expect(health.ok()).toBeTruthy();
    expect(new URL(health.url()).origin).toBe(new URL(page.url()).origin);
    const healthBody = await health.json();
    expect(healthBody).toMatchObject({
      ok: true,
      database: "connected",
      version: expect.stringMatching(/^\d+\.\d+\.\d+/),
      schemaVersion: expect.any(Number),
    });
    // The version and schema left the sidebar; System status states both.
    await page.goto("/system-status");
    // Design change: the version and data format are rows of the current-state table.
    const stats = page.getByTestId("status-now");
    await expect(stats).toContainText(`v${healthBody.version}`);
    await expect(stats.getByTitle(tt("manage.supportsFormat", { version: healthBody.schemaVersion }))).toHaveText(
      `v${healthBody.version}`,
    );
  });

  test("shows an empty state when there are no project deletion audits", async ({ page }) => {
    await page.goto("/projects/deletion-audit");
    const deletionAudit = page.getByTestId("project-deletion-audit");
    await expect(deletionAudit).toContainText(tt("projects.noDeletionHistory"));
    await expect(deletionAudit).not.toContainText(tt("projects.couldNotLoadDeletionHistory"));
    for (const width of [1440, 960, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await expectNoHorizontalOverflow(page);
    }
  });

  test("shows the global API offline banner and refreshes after the API reconnects", async ({ page }) => {
    let dashboardRequestCount = 0;
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/dashboard") {
        dashboardRequestCount += 1;
      }
    });
    await page.route("**/api/**", (route) => route.abort());
    await page.goto("/");

    const offlineBanner = page.getByRole("alert").filter({ hasText: tt("app.cannotReachTheWorkIntelligence") });
    await expect(offlineBanner).toBeVisible();
    for (const width of [1440, 960, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await expect(offlineBanner).toBeVisible();
      await expectNoHorizontalOverflow(page);
    }
    const failedRequestCount = dashboardRequestCount;

    await page.unroute("**/api/**");
    await expect.poll(() => dashboardRequestCount, { timeout: 20_000 }).toBeGreaterThan(failedRequestCount);
    await expect(offlineBanner).toBeHidden({ timeout: 15_000 });
    await expect(page.getByRole("heading", { name: todayHeading })).toBeVisible();
  });

  test("keeps the report synthesis card readable with sourced sections and versions", async ({ page, request }) => {
    await page.goto("/");
    await page.getByTestId("nav-reports").click();
    await expect(page.getByRole("heading", { name: tt("nav.reports") }).first()).toBeVisible();

    const synthesis = page.getByTestId("report-synthesis");
    await expect(synthesis).toBeVisible();
    await expect(synthesis).toContainText("Browser regression report updated");
    // Design change: a finished synthesis is signed by its line under the title, not by a status badge.
    await expect(synthesis).toContainText(tt("reports.synthesizedByAgent"));
    // Design change: a section of one block is titled by the block; the category heads its menu.
    const openItems = synthesis.locator('[data-section="nextSteps"]');
    await openItems.getByRole("button", { name: tt("presentation.actions"), exact: true }).click();
    await expect(page.getByRole("menu", { name: tt("common.statusOpenItems") })).toBeVisible();
    await page.keyboard.press("Escape");
    // Design change: the sources of a block are a fold that lists them by name.
    await expect(
      synthesis
        .locator("summary")
        .filter({ hasText: tt("reports.sourceWork") })
        .first(),
    ).toBeVisible();
    const history = page.getByTestId("report-synthesis-history");
    await expect(history).toContainText(tt("reports.pastVersions"));
    await history.locator("summary").click();
    await expect(history.getByTestId("report-synthesis-version")).toHaveCount(2);
    await expect(history).toContainText("Browser regression report");

    const breakdown = page.getByTestId("report-breakdown");
    await expect(breakdown).toContainText(tt("reports.byDay"));
    await expect(breakdown).toContainText(tt("reports.projectShare"));
    const periods = page.getByRole("radiogroup", { name: tt("reports.chooseReportPeriod") });
    await periods.getByRole("radio", { name: tt("common.day") }).click();
    await expect(breakdown).toContainText(tt("reports.workCompletedThatDay"));
    await periods.getByRole("radio", { name: tt("reports.year") }).click();
    await expect(breakdown).toContainText(tt("reports.byQuarter"));
    await periods.getByRole("radio", { name: tt("common.week") }).click();
    await expect(breakdown).toContainText(tt("reports.byDay"));

    // Design change: asking for a new synthesis is a fold of the article.
    await synthesis
      .locator("summary")
      .filter({ hasText: tt("reports.regenerateSection") })
      .click();
    await synthesis.getByRole("button", { name: tt("reports.reSynthesizeThisReport"), exact: true }).click();
    await expect(synthesis).toContainText(tt("common.pending"));
    await expect(synthesis.getByRole("button", { name: tt("reports.cancelThisCleanup") })).toBeVisible();
    await expect(synthesis.getByRole("button", { name: tt("common.copyAgentInstruction") })).toBeVisible();

    const pendingResponse = await request.get(
      `/api/reports/synthesis-requests?period=week&date=${reportDate}&scopeType=all&status=pending`,
    );
    const pending = (await pendingResponse.json()) as { requests: Array<{ id: string }> };
    const agentSummary = await postJson(request, "/api/reports/summaries", {
      requestId: pending.requests[0]?.id,
      title: "Browser regression report by Agent",
      executiveSummary: "Saved while the report page was open.",
      highlights: [
        { title: "Auto refresh", detail: "The page picked this up by itself.", sourceSessionIds: [sessionId] },
      ],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [sessionId],
      generatedByAgent: "Playwright fixture",
      promptVersion: "e2e-fixture-v3",
    });
    expect(agentSummary.outcome).toBe("report_summary_saved");
    await expect(page.getByText(tt("reports.theAgentFinishedTheAi"))).toBeVisible({ timeout: 15_000 });
    await expect(synthesis).toContainText("Browser regression report by Agent");

    await page.getByRole("tab", { name: tt("labels.rawRecords") }).click();
    await expect(page.getByTestId("raw-records-shown")).toBeVisible();
    await expectListScrollsWithReader(page, tt("reports.rawReportRecordsList"));

    await page.getByRole("tab", { name: tt("labels.evidence") }).click();
    await expectListScrollsWithReader(page, tt("reports.reportEvidenceList"));
  });

  test("builds a report for a custom date range", async ({ page }) => {
    for (const width of [1440, 960, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/reports");
      // Design change: below 768px the chapters and the chapter being read are one column each.
      const inOverview = async (check: () => Promise<void>) => {
        if (width < 768) await page.getByRole("tab", { name: new RegExp(`^${tt("common.overview")}`) }).click();
        await check();
        if (width < 768) await page.getByRole("button", { name: tt("reports.backToChapters"), exact: true }).click();
      };
      await inOverview(() => expect(page.getByTestId("report-breakdown")).toBeVisible());
      const periodControl = page.getByTestId("report-period-date-control");
      const controlBounds = () =>
        periodControl.evaluate((element) => {
          const { x, y, width: controlWidth, height } = element.getBoundingClientRect();
          return { x, y, width: controlWidth, height };
        });
      const defaultBounds = await controlBounds();

      if (width === 1440) {
        const periodSelector = page.getByRole("radiogroup", { name: tt("reports.chooseReportPeriod") });
        for (const period of [
          tt("common.day"),
          tt("common.week"),
          tt("common.month"),
          tt("reports.quarter"),
          tt("reports.year"),
        ]) {
          await periodSelector.getByRole("radio", { name: period, exact: true }).click();
          await periodControl.getByRole("button").click();
          const datePicker = page.getByRole("dialog", { name: tt("reports.chooseReportDate") });
          await expect(
            datePicker.getByRole("button", { name: dayNameIn("zh-TW", reportDate), exact: true }),
          ).toBeVisible();
          await datePicker.getByRole("button", { name: dayNameIn("zh-TW", reportDate), exact: true }).click();
          await expect(datePicker).toHaveCount(0);
        }
        expect(await controlBounds()).toEqual(defaultBounds);
      }

      await page
        .getByRole("radiogroup", { name: tt("reports.chooseReportPeriod") })
        .getByRole("radio", { name: tt("reports.custom") })
        .click();
      await expect(page).toHaveURL(
        /period=custom.*from=\d{4}-\d{2}-\d{2}.*to=\d{4}-\d{2}-\d{2}|period=custom.*to=.*from=/,
      );
      await inOverview(async () => {
        await expect(page.locator(".reports__kicker")).toContainText(tt("common.customRange"));
        await expect(page.getByTestId("report-breakdown")).toContainText(tt("reports.byDay"));
        await expect(page.getByText(tt("reports.chooseTheStartAndEnd"), { exact: true })).toHaveCount(0);
      });
      expect(await controlBounds()).toEqual(defaultBounds);

      await periodControl.getByRole("button").click();
      const picker = page.getByRole("dialog", { name: tt("ui.chooseDateRange") });
      await expect(picker.getByRole("button", { name: tt("ui.anyDate"), exact: true })).toHaveCount(0);
      await picker.getByRole("button", { name: tt("ui.last7Days"), exact: true }).click();
      await inOverview(() => expect(page.getByTestId("report-breakdown")).toContainText(tt("reports.byDay")));
      expect(await controlBounds()).toEqual(defaultBounds);

      await periodControl.getByRole("button").click();
      const calendarDays = picker.getByRole("button", { name: dayNamePattern("zh-TW") });
      await calendarDays.nth(10).click();
      await expect(picker).toContainText(ttPattern("ui.startsChooseAnEndDate"));
      await calendarDays.nth(12).click();
      await expect(picker).toHaveCount(0);
      await inOverview(async () => {
        await expect(page.getByTestId("report-breakdown")).toContainText(tt("reports.byDay"));
        await expect(page.getByText(tt("reports.chooseTheStartAndEnd"), { exact: true })).toHaveCount(0);
      });
      expect(await controlBounds()).toEqual(defaultBounds);
    }

    await page.getByRole("tab", { name: new RegExp(`^${tt("common.overview")}`) }).click();
    await expect(
      page.getByTestId("report-synthesis").getByRole("button", { name: tt("reports.askAgentToSynthesizeThis") }),
    ).toBeEnabled();

    await page.goto(`/reports/overview?period=custom&from=${reportDate}&to=${reportDate}`);
    await expect(page.getByTestId("report-breakdown")).toContainText(tt("reports.byDay"));
    // Design change: the line over the article writes the range in words.
    const [, month, dayOfMonth] = reportDate.split("-").map(Number);
    const day = tt("common.monthDay", { month: month!, day: dayOfMonth! });
    await expect(page.locator(".reports__kicker")).toHaveText(`${tt("common.customRange")} · ${day}`);

    await page.goto("/reports/overview?period=custom");
    await expect(page.getByTestId("report-breakdown")).toContainText(tt("reports.byDay"));
    await expect(page).toHaveURL(/period=custom.*from=\d{4}-\d{2}-\d{2}.*to=\d{4}-\d{2}-\d{2}/);

    await page.goto(`/reports/overview?period=custom&from=${reportDate}`);
    await expect(page.getByTestId("report-breakdown")).toContainText(tt("reports.byDay"));
    await expect(page).toHaveURL(/period=custom.*from=\d{4}-\d{2}-\d{2}.*to=\d{4}-\d{2}-\d{2}/);
  });

  test("starts Worklog and Knowledge at their first 50 records and says how many there are", async ({ page }) => {
    await page.goto("/");
    await page.getByTestId("nav-sessions").click();
    await expect(page.getByRole("heading", { name: tt("common.workHistory") }).first()).toBeVisible();

    const listTotal = async (list: string) => {
      const answer = await (await page.request.get(`/api/${list}?page=1&pageSize=1`)).json();
      return (answer as { pageInfo: { total: number } }).pageInfo.total;
    };
    const shownOf = (total: number) =>
      tt("attention.shownOf", { shown: Math.min(total, 50), count: total.toLocaleString("en-US") });
    await expect(page.getByTestId("sessions-shown")).toHaveText(shownOf(await listTotal("sessions")));
    const sessionList = await expectBoundedVirtualList(page, tt("sessions.workHistoryList"));
    // The virtual list places rows by estimated heights first and corrects them once ResizeObserver has
    // measured them, so wait for the layout to settle instead of sampling a single frame.
    await expect
      .poll(() =>
        sessionList.getByTestId("session-row").evaluateAll((rows) => {
          const boxes = rows.map((row) => row.getBoundingClientRect());
          return Math.max(0, ...boxes.slice(1).map((box, index) => (boxes[index]?.bottom ?? 0) - box.top));
        }),
      )
      .toBeLessThanOrEqual(1);

    await page.getByTestId("nav-knowledge").click();
    await expect(page.getByRole("heading", { name: tt("nav.knowledge") }).first()).toBeVisible();
    await page.getByRole("tab", { name: entriesTab }).click();
    await expect(page.getByRole("tab", { name: entriesTab })).toHaveAttribute("aria-selected", "true");
    const known = await listTotal("knowledge");
    await expect(page.getByTestId("knowledge-shown")).toHaveText(shownOf(known));
    // Design change: rows are not virtualized (that reset the scroll on every refetch), so every one read is rendered.
    await expect(page.getByTestId("knowledge-row")).toHaveCount(Math.min(known, 50));
  });

  // The canvas is gone: a node is chosen in the connection finder, which keeps the way to its source Session.
  test("keeps the connection finder and source detail navigation available", async ({ page }) => {
    await page.goto(`/graph?project=${projectId}`);
    await expect(page.getByRole("heading", { name: tt("nav.workGraph") }).first()).toBeVisible();

    await page.getByRole("button", { name: tt("threads.moreActions") }).click();
    await page.getByRole("menuitem", { name: tt("threads.findConnection") }).click();
    const finder = page.getByTestId("graph-path");
    await finder.getByLabel(tt("threads.pathFrom")).selectOption({
      label: tt("graph.nodeKindAndLabel", {
        value: tt("labels.workSession"),
        value2: "Browser regression fixture session",
      }),
    });
    await page.getByRole("button", { name: tt("graph.viewSessionDetails") }).click();
    // The record takes the finder's place, docked beside the thread list as on every list-and-reader page.
    await expect(finder).toBeHidden();
    await expect(page.getByRole("region", { name: tt("session.sessionDetails") })).toContainText(
      "Browser regression fixture session",
    );
  });

  test("keeps Session detail usable on a narrow viewport", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/");
    await page.getByTestId("nav-sessions").click();
    // A bottom bar stays on screen; there is no drawer to close.
    await expect(page.getByTestId("nav-sessions")).toBeInViewport();
    const firstRow = page.getByTestId("session-row").filter({ hasText: "Browser regression fixture session" }).first();
    await expect(firstRow).toBeVisible();
    await firstRow.click();
    const detail = page.getByRole("dialog");
    await expect(detail).toBeVisible();
    const workSummary = page.getByTestId("session-work-summary");
    await expect(workSummary).toContainText(tt("labels.outcomes"));
    await expect(workSummary).toContainText("The browser fixture remains readable.");
    await expect(workSummary).toContainText(tt("session.nextUp"));

    await expect(detail).toBeInViewport({ ratio: 1 });
    await expectNoHorizontalOverflow(page);
    await page.getByRole("button", { name: tt("session.backToList"), exact: true }).click();
    await expect(detail).toBeHidden();
  });

  test("keeps every page free of horizontal overflow on narrow viewports", async ({ page }) => {
    for (const width of [640, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [path, heading] of pageRoutes) {
        await page.goto(path);
        await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
        await expectNoHorizontalOverflow(page);
      }
    }
  });

  test("keeps every page free of horizontal overflow in English, whose copy runs longer", async ({ page }) => {
    await page.addInitScript(() => window.localStorage.setItem("work-intelligence:locale", "en-US"));
    for (const width of [640, 390]) {
      await page.setViewportSize({ width, height: 844 });
      for (const [path] of pageRoutes) {
        await page.goto(path);
        await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
        await expect(page.getByRole("heading").first()).toBeVisible();
        await expectNoHorizontalOverflow(page);
      }
    }
  });

  test("supports direct page routes @cross-browser", async ({ page }) => {
    for (const [path, heading] of pageRoutes) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
      await expect(page).toHaveURL(new RegExp(`${path}(\\?|$)`));
    }

    await page.goto("/worklog");
    await expect(page).toHaveURL(/\/sessions$/);
    await expect(page.getByRole("heading", { name: tt("common.workHistory") }).first()).toBeVisible();
  });

  test("redirects the root and unknown paths and keeps back/forward history @cross-browser", async ({ page }) => {
    await page.goto("/");
    await expect(page).toHaveURL(/\/dashboard$/);
    await page.goto("/no-such-page");
    await expect(page).toHaveURL(/\/dashboard$/);

    await page.goto("/system-status");
    await expect(page.getByRole("heading", { name: tt("manage.currentState") }).first()).toBeVisible();
    // The navigation entry is labelled "History" and carries a count; the page keeps its own title.
    await page.getByTestId("nav-sessions").click();
    await expect(page).toHaveURL(/\/sessions$/);
    await expect(page.getByRole("heading", { name: tt("common.workHistory") }).first()).toBeVisible();

    await page.goBack();
    await expect(page).toHaveURL(/\/system-status$/);
    await expect(page.getByRole("heading", { name: tt("manage.currentState") }).first()).toBeVisible();
    await page.goForward();
    await expect(page).toHaveURL(/\/sessions$/);
    await expect(page.getByRole("heading", { name: tt("common.workHistory") }).first()).toBeVisible();
  });

  test("shows the read-only system status page", async ({ page }) => {
    await page.goto("/system-status");
    // Design change: the cards became one table, and the details are collapsed sections.
    const now = page.getByTestId("status-now");
    await expect(now.getByText(tt("systemStatus.appVersion"), { exact: true })).toBeVisible();
    await expect(now.getByText(tt("systemStatus.database"), { exact: true })).toBeVisible();
    await expect(now.getByText(tt("manage.liveUpdates"), { exact: true })).toBeVisible();
    await openStatusFold(page, "files");
    await expect(page.getByText(tt("systemStatus.latestAutomaticBackup"), { exact: true })).toBeVisible();
    await openStatusFold(page, "maintenance");
    await expect(page.getByTestId("status-fold-maintenance")).toContainText(
      new RegExp(`${tt("systemStatus.maintenanceResult")}|${tt("systemStatus.noMaintenanceHistory")}`),
    );
    await openStatusFold(page, "autostart");
    const userService = page.getByTestId("user-service");
    await expect(userService).toBeVisible();
    await expect(userService.getByText(tt("systemStatus.startAtLogin"), { exact: true })).toBeVisible();
    await expect(userService.getByText(tt("systemStatus.serviceConfiguration"), { exact: true })).toBeVisible();
    await expect(userService.getByText(tt("systemStatus.serviceLog"), { exact: true })).toBeVisible();
    for (const width of [1440, 960, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await expectNoHorizontalOverflow(page);
    }
    // Design change: a command appears only in the restore section of Backup and restore.
    await expect(page.getByText("pnpm check")).toHaveCount(0);
    // Design change: Agent connections is its own entry of the management list.
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.getByTestId("manage-agents").click();
    const agentConnections = page.getByTestId("agent-connections");
    await expect(agentConnections.getByText("Codex", { exact: true })).toBeVisible();
    await expect(agentConnections.getByText("Claude Code", { exact: true })).toBeVisible();
    await expect(agentConnections.getByTestId("agent-registration")).toHaveCount(2);
    await expect(agentConnections.getByTestId("agent-reminder")).toHaveCount(2);
    await page.getByTestId("manage-status").click();
    await expect(page.getByTestId("agent-mcp-reconnect")).toContainText(tt("systemStatus.reconnect"));
    await page.getByTestId("manage-agents").click();

    for (const width of [1440, 960, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await expectNoHorizontalOverflow(page);
    }
  });

  test("guides first-run setup only while a project or Session is missing and passes axe @accessibility", async ({
    page,
    request,
  }) => {
    let mode: "no-project" | "no-session" | "complete" = "no-project";
    const mutatingRequests: string[] = [];
    const disconnectedAgents: SystemAgentConnections = {
      codex: { mcpRegistered: "missing", canonicalSkill: "missing", legacySkill: "missing", hook: "missing" },
      claudeCode: { mcpRegistered: "missing", skill: "missing", hook: "missing" },
    };
    page.on("request", (request) => {
      if (request.url().includes("/api/") && request.method() !== "GET") {
        mutatingRequests.push(`${request.method()} ${request.url()}`);
      }
    });
    // Read once, before the page asks: a handler that reads the server itself can still be doing so when the test ends, and
    // Playwright then fails the test that runs next.
    const real = (await (await request.get("/api/dashboard")).json()) as { trackedProjects: number };
    await page.route("**/api/dashboard", (route) =>
      route.fulfill({
        json:
          mode === "complete"
            ? real
            : { ...real, trackedProjects: mode === "no-session" ? 1 : 0, finalizedSessions: 0, recentSessions: [] },
      }),
    );
    await page.route("**/api/projects", async (route) => {
      if (mode === "no-project") {
        await route.fulfill({ json: [] });
        return;
      }
      await route.continue();
    });
    await page.route("**/api/system/status", async (route) => {
      await route.fulfill({
        contentType: "application/json",
        body: JSON.stringify({
          mcp: {
            restartRequired: false,
            monitoringAvailable: false,
            activeProcesses: 0,
            outdatedProcesses: 0,
            updateAvailableProcesses: 0,
          },
          agents: disconnectedAgents,
        }),
      });
    });

    await page.goto("/dashboard");
    const checklist = page.getByTestId("first-run-checklist");
    await expect(checklist).toBeVisible();
    await expect(checklist.getByTestId("first-run-step-project")).toContainText(tt("status.toDo"));
    await expect(checklist.getByTestId("first-run-step-tracking")).toContainText(tt("status.toDo"));
    await expect(checklist.getByTestId("first-run-step-agent")).toContainText(tt("status.toDo"));
    await expect(checklist.getByRole("link", { name: tt("common.addProject") })).toHaveAttribute("href", "/projects");
    await expect(checklist.getByRole("button", { name: tt("dashboard.copyInstallCommand") })).toBeVisible();
    const { violations } = await new AxeBuilder({ page }).analyze();
    expect(violations.filter((violation) => violation.impact === "critical" || violation.impact === "serious")).toEqual(
      [],
    );

    mode = "no-session";
    await page.reload();
    await expect(page.getByTestId("first-run-step-project")).toContainText(tt("common.completedStatus"));
    await expect(page.getByTestId("first-run-step-tracking")).toContainText(tt("common.completedStatus"));
    await expect(page.getByTestId("first-run-step-session")).toContainText(tt("status.toDo"));
    await expect(page.getByText(tt("dashboard.pleaseSummarizeTheWorkJust"))).toBeVisible();

    mode = "complete";
    await page.reload();
    // The checklist is also absent before the answer; the count of tracked projects shows the answer has been drawn.
    // Design change: that count is in the overview, opened from the foot of the list and closed again here.
    await openOverview(page);
    await expect(
      page.getByText(ttPattern("dashboard.projectsTrackedCount", { trackedProjects: real.trackedProjects })),
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(
      page.getByText(tt("dashboard.nothingSelected")).or(page.getByTestId("attention-reader")),
    ).toBeVisible();
    await expect(page.getByTestId("first-run-checklist")).toHaveCount(0);
    expect(mutatingRequests).toEqual([]);
  });

  test("shows stale MCP connections and refreshes them from the system status API", async ({ page, request }) => {
    let current = 0;
    const mcpStatuses = [
      {
        restartRequired: true,
        monitoringAvailable: true,
        activeProcesses: 2,
        outdatedProcesses: 1,
        updateAvailableProcesses: 0,
        message: "磁碟上的 Work Intelligence MCP 建置已更新，請重新連線 MCP。",
      },
      {
        restartRequired: false,
        updateAvailable: true,
        monitoringAvailable: true,
        activeProcesses: 2,
        outdatedProcesses: 0,
        updateAvailableProcesses: 1,
        message: "MCP 有新版可用，仍可照常讀寫。",
      },
      {
        restartRequired: false,
        monitoringAvailable: true,
        activeProcesses: 1,
        outdatedProcesses: 0,
        updateAvailableProcesses: 0,
        message: "所有可監測的 MCP 連線都是目前建置。",
      },
      {
        restartRequired: false,
        monitoringAvailable: false,
        activeProcesses: 0,
        outdatedProcesses: 0,
        updateAvailableProcesses: 0,
        message: "無法確認 MCP heartbeat 狀態。",
      },
      {
        restartRequired: false,
        monitoringAvailable: true,
        activeProcesses: 0,
        outdatedProcesses: 0,
        updateAvailableProcesses: 0,
        message: "尚無可監測的 MCP 連線。",
      },
    ];
    // Read once, before the page asks: a refresh sends two requests and the page shows the first answer, so a handler that
    // reads the server itself can still be doing so when the test ends.
    const real = (await (await request.get("/api/system/status")).json()) as { mcp: Record<string, unknown> };
    await page.route("**/api/system/status", (route) =>
      route.fulfill({ json: { ...real, mcp: mcpStatuses[current] } }),
    );

    await page.goto("/system-status");
    // Design change: the warning is listed under what needs doing, and its section opens with it.
    await expect(page.getByText(tt("systemStatus.mcpNeedsToReconnect"))).toBeVisible();
    await expect(
      page
        .getByTestId("mcp-connection")
        .getByText("磁碟上的 Work Intelligence MCP 建置已更新，請重新連線 MCP。", { exact: true }),
    ).toBeVisible();

    current += 1;
    await page.getByRole("button", { name: tt("manage.checkAgain") }).click();
    await expect(page.getByTestId("agent-mcp-reconnect")).toContainText(tt("status.updateAvailable"));
    await expect(page.getByText(tt("systemStatus.mcpNeedsToReconnect"))).toHaveCount(0);
    const mcpCard = page.getByTestId("mcp-connection");
    await expect(mcpCard.getByText(tt("systemStatus.processesWithAnUpdateAvailable"))).toBeVisible();
    await expect(
      mcpCard.getByText(tt("systemStatus.outdatedProcessCount", { outdatedProcesses: 1 }), { exact: true }),
    ).toBeVisible();
    await expect(
      mcpCard.getByText(tt("systemStatus.updateAvailableProcessCount", { updateAvailableProcesses: 0 }), {
        exact: true,
      }),
    ).toBeVisible();
    for (const width of [1440, 960, 375]) {
      await page.setViewportSize({ width, height: 900 });
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    }

    current += 1;
    await page.getByRole("button", { name: tt("manage.checkAgain") }).click();
    await expect(page.getByText(tt("systemStatus.mcpNeedsToReconnect"))).toHaveCount(0);
    await expect(page.getByText(tt("status.currentVersion"))).toBeVisible();
    await expect(page.getByTestId("agent-mcp-reconnect")).toContainText(tt("status.noReconnectNeeded"));

    current += 1;
    await page.getByRole("button", { name: tt("manage.checkAgain") }).click();
    await expect(page.getByTestId("agent-mcp-reconnect")).toContainText(tt("status.cannotConfirm"));

    current += 1;
    await page.getByRole("button", { name: tt("manage.checkAgain") }).click();
    await expect(page.getByTestId("agent-mcp-reconnect")).toContainText(tt("status.noConnectionsToConfirmYet"));
  });

  test("has no critical or serious axe violations on primary and management pages @accessibility", async ({ page }) => {
    test.setTimeout(90_000);
    const failures: string[] = [];

    for (const [path, heading] of accessibilityRoutes) {
      await page.goto(path);
      await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();

      const { violations } = await new AxeBuilder({ page }).analyze();
      for (const violation of violations) {
        if (violation.impact !== "critical" && violation.impact !== "serious") continue;

        const selectors = violation.nodes.map((node) => node.target.join(" ")).join("; ");
        failures.push(`${path}: ${violation.id} — ${violation.help}${selectors ? ` (${selectors})` : ""}`);
      }
    }

    expect(failures, `axe found critical or serious accessibility issues:\n${failures.join("\n")}`).toEqual([]);
  });

  test("stays dark when the system and an earlier saved preference ask for light", async ({ page }) => {
    await page.emulateMedia({ colorScheme: "light" });
    await page.addInitScript(() => window.localStorage.setItem("work-intelligence:theme", "light"));
    // Design change: preferences are their own section of the status address.
    await page.goto("/system-status?section=preferences");
    await expect(page.getByTestId("preferences")).toBeVisible();

    const colours = await page.evaluate(() => ({
      scheme: getComputedStyle(document.documentElement).colorScheme,
      background: getComputedStyle(document.body).backgroundColor,
    }));
    // The dark page colour is the ink-blue token now.
    expect(colours).toEqual({ scheme: "dark", background: "oklch(0.185 0.024 258)" });
    await expect(page.getByTestId("preferences").getByRole("radiogroup")).toHaveCount(1);
  });

  test("switches the interface language in System status and remembers it", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: todayHeading }).first()).toBeVisible();

    await page.goto("/system-status?section=preferences");
    await page.getByTestId("preferences").getByRole("radio", { name: LANGUAGE_NAMES["en-US"] }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "en-US");
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: todayHeadingEnglish }).first()).toBeVisible();
    await expect(page.getByRole("link", { name: textIn("en-US", "nav.history") }).first()).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "en-US");

    await page.reload();
    await expect(page.getByRole("heading", { name: todayHeadingEnglish }).first()).toBeVisible();

    await page.goto("/system-status?section=preferences");
    const preferences = page.getByTestId("preferences");
    await preferences.getByRole("radio", { name: LANGUAGE_NAMES["zh-TW"] }).click();
    await expect(page.getByRole("heading", { name: tt("systemStatus.personalPreferences") }).first()).toBeVisible();
    await expect(page.locator("html")).toHaveAttribute("lang", "zh-TW");
  });

  test("opens the Session panel from a ?session deep link and closes it", async ({ page }) => {
    await page.goto(`/sessions?session=${sessionId}`);
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    await expect(panel).toBeVisible();
    await expect(panel).toContainText("Browser regression fixture session");
    await expect(panel).toContainText(tt("session.changedFilesAreNotGit"));
    await page.keyboard.press("Escape");
    await expect(panel).toBeHidden();
    await expect(page).not.toHaveURL(/session=/);
  });

  test("shows the count of masked sensitive values in Session details", async ({ page, request }) => {
    const token = `ghp_${"X".repeat(36)}`;
    const result = await postJson<{ session: SessionRecord; redactions: { total: number } }>(
      request,
      "/api/work/finalize",
      {
        projectRoot,
        idempotencyKey: `browser-regression-redaction-${process.pid}`,
        title: `Redaction fixture ${token}`,
        summary: `Sensitive summary ${token}`,
        changedFiles: [],
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      },
    );
    expect(result.redactions.total).toBe(2);

    await page.goto(`/sessions?session=${result.session.id}`);
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    await expect(
      panel.getByRole("status").filter({ hasText: tt("session.sensitiveValuesRedacted", { redactionCount: 2 }) }),
    ).toHaveText(tt("session.sensitiveValuesRedacted", { redactionCount: 2 }));
    await expect(panel).not.toContainText(token);
  });

  test("edits a Session summary and workSummary in place from the panel", async ({ page, request }) => {
    const editable = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `browser-regression-editable-${process.pid}`,
      title: "Editable fixture session",
      summary: "Original editable summary.",
      workSummary: {
        outcomes: ["Original outcome."],
        scope: ["Original scope."],
        decisions: [],
        verification: [],
        nextSteps: [],
      },
      changedFiles: [],
      verification: { status: "not_run" },
    });
    const editableId = editable.session.id;

    await page.goto(`/sessions?session=${editableId}`);
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    await expect(panel).toContainText("Original editable summary.");
    await panel.getByRole("button", { name: tt("session.editSession") }).click();

    const editor = page.getByRole("dialog", { name: tt("session.editSession") });
    await expect(editor).toBeVisible();
    await editor.getByLabel(tt("session.title")).fill("Edited fixture title");
    await editor.getByLabel(tt("session.summary")).fill("Edited summary from the Web UI.");
    await editor.getByLabel(tt("labels.outcomes")).fill("Edited outcome one.\nEdited outcome two.");
    await editor.getByLabel(tt("session.verificationStatus")).selectOption("passed");
    await editor.getByLabel(tt("session.verificationNotes")).fill("Ran pnpm test after the fix.");
    await editor.getByRole("button", { name: tt("common.saveChanges") }).click();

    await expect(editor).toBeHidden();
    await expect(panel.getByRole("heading", { name: "Edited fixture title" })).toBeVisible();
    await expect(panel).toContainText("Edited summary from the Web UI.");
    await expect(panel).toContainText("Edited outcome two.");
    await expect(panel).toContainText("Original scope.");

    await expect(panel).toContainText(tt("session.verificationChangeHistory"));

    const detail = (await (await request.get(`/api/sessions/${editableId}`)).json()) as {
      session: { id: string; title: string; summary: string; workSummary: { outcomes: string[]; scope: string[] } };
      verificationHistory: Array<{ source: string; previous?: { status: string }; resulting: { status: string } }>;
    };
    expect(detail.session).toMatchObject({
      id: editableId,
      title: "Edited fixture title",
      summary: "Edited summary from the Web UI.",
      workSummary: { outcomes: ["Edited outcome one.", "Edited outcome two."], scope: ["Original scope."] },
      verification: { status: "passed", summary: "Ran pnpm test after the fix." },
    });
    expect(detail.verificationHistory).toEqual([
      expect.objectContaining({
        source: "web",
        previous: { status: "not_run" },
        resulting: expect.objectContaining({ status: "passed" }),
      }),
    ]);
  });

  test("voids a Session from the panel, lists it under the voided filter, and restores it", async ({
    page,
    request,
  }) => {
    const target = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `browser-regression-voidable-${process.pid}`,
      title: "Voidable fixture session",
      summary: "Recorded by mistake.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "not_run" },
    });
    const targetId = target.session.id;

    await page.goto(`/sessions?session=${targetId}`);
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    await panel.getByRole("button", { name: tt("session.moreActions") }).click();
    await page.getByRole("menuitem", { name: tt("session.voidSession") }).click();
    const dialog = page.getByRole("dialog", { name: tt("session.voidSession") });
    await dialog.getByLabel(tt("session.reasonLabel")).fill("Recorded while testing.");
    await dialog.getByRole("button", { name: tt("common.void"), exact: true }).click();
    await expect(dialog).toBeHidden();
    await expect(panel).toContainText(tt("session.thisSessionIsVoided"));
    await expect(panel).toContainText("Recorded while testing.");

    await page.goto("/sessions?voided=only");
    await expect(page.getByTestId("session-row").filter({ hasText: "Voidable fixture session" })).toBeVisible();
    await page.goto("/sessions");
    // Every row is also absent before the answer; the first one shows the answer has been drawn.
    await expect(page.getByTestId("session-row").first()).toBeVisible();
    await expect(page.getByTestId("session-row").filter({ hasText: "Voidable fixture session" })).toHaveCount(0);

    await page.goto(`/sessions?session=${targetId}`);
    await panel.getByRole("button", { name: tt("session.restore") }).click();
    await page
      .getByRole("dialog", { name: tt("session.restoreThisSession") })
      .getByRole("button", { name: tt("session.restore") })
      .click();
    await expect(panel).not.toContainText(tt("session.thisSessionIsVoided"));
    await expect(panel.getByRole("button", { name: tt("session.moreActions") })).toBeVisible();
  });

  test("permanently deletes a voided Session from the panel after a danger confirmation", async ({ page, request }) => {
    const target = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `browser-regression-deletable-${process.pid}`,
      title: "Deletable fixture session",
      summary: "Recorded as a test.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Fixture item."] },
      changedFiles: [],
      verification: { status: "not_run" },
    });
    const targetId = target.session.id;
    const voided = await request.patch(`/api/sessions/${targetId}/void`, {
      data: { voided: true, reason: "Recorded as a test." },
    });
    expect(voided.ok()).toBe(true);

    await page.goto(`/sessions?session=${targetId}`);
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    await expect(panel).toContainText(tt("session.thisSessionIsVoided"));
    await panel.getByRole("button", { name: tt("session.deletePermanently") }).click();
    const confirm = page.getByRole("dialog", { name: tt("session.deleteSessionPermanently") });
    await expect(confirm).toContainText("Deletable fixture session");
    await confirm.getByRole("button", { name: tt("session.deletePermanently") }).click();

    await expect(panel).toBeHidden();
    expect((await request.get(`/api/sessions/${targetId}`)).status()).toBe(404);
    await page.goto("/sessions?voided=only");
    // Every row is also absent before the answer; a row, or the words for a list without one, shows it has been drawn.
    await expect(
      page
        .getByTestId("session-row")
        .first()
        .or(page.getByText(tt("sessions.noSessionsMatchTheFilters"))),
    ).toBeVisible();
    await expect(page.getByTestId("session-row").filter({ hasText: "Deletable fixture session" })).toHaveCount(0);

    // The deletion wrote a pre-deletion snapshot; remove it so later backup tests start from an empty list.
    const backups = (await (await request.get("/api/backups")).json()) as {
      backups: Array<{ kind: string; fileName: string }>;
    };
    const snapshot = backups.backups.find((backup) => backup.kind === "session_deletion");
    expect(snapshot).toBeDefined();
    const removed = await request.delete(`/api/backups/${encodeURIComponent(snapshot?.fileName ?? "")}`, {
      data: {},
    });
    expect(removed.ok()).toBe(true);
  });

  test("links two Sessions from the panel and shows the link on both sides", async ({ page, request }) => {
    await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `browser-regression-link-plan-${process.pid}`,
      title: "Linkable planning session",
      summary: "Planned the work.",
      changedFiles: [],
      verification: { status: "not_run" },
    });
    const build = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `browser-regression-link-build-${process.pid}`,
      title: "Linkable implementation session",
      summary: "Implemented the plan.",
      changedFiles: [],
      verification: { status: "not_run" },
    });

    await page.goto(`/sessions?session=${build.session.id}`);
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    const links = panel.getByTestId("session-links");
    await links.getByText(tt("session.linkedSessions")).click();
    await links.getByRole("button", { name: tt("session.addLink") }).click();
    const dialog = page.getByRole("dialog", { name: tt("session.addSessionLink") });
    await dialog.getByLabel(tt("session.searchForASessionTo")).fill("Linkable planning");
    await dialog.getByLabel(/Linkable planning session/).check();
    await dialog.getByRole("button", { name: tt("session.createLink") }).click();
    await expect(dialog).toBeHidden();
    await expect(links).toContainText(tt("labels.continues"));

    await links.getByRole("link", { name: "Linkable planning session" }).click();
    await expect(panel).toContainText("Linkable planning session");
    await expect(panel.getByTestId("session-links")).toContainText(tt("labels.continuedBy"));
    await expect(panel.getByTestId("session-links")).toContainText("Linkable implementation session");
  });

  test("resizes the Session panel from its edge and remembers the width", async ({ page }) => {
    await page.goto(`/sessions?session=${sessionId}`);
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    await expect(panel).toBeVisible();
    const handle = panel.getByRole("separator", { name: tt("ui.resize", { label: tt("session.sessionDetails") }) });
    const before = (await panel.boundingBox())?.width ?? 0;
    await handle.focus();
    await page.keyboard.press("ArrowLeft");
    await page.keyboard.press("ArrowLeft");
    await expect.poll(async () => (await panel.boundingBox())?.width ?? 0).toBeGreaterThan(before + 40);
    const resized = Number(await handle.getAttribute("aria-valuenow"));

    await page.reload();
    await expect(panel).toBeVisible();
    await expect(handle).toHaveAttribute("aria-valuenow", String(resized));
  });

  // Node search and the derived relationships went with the canvas; threads.spec.ts searches the thread list.
  test("explains the relation between two records", async ({ page }) => {
    await page.goto(`/graph?project=${projectId}`);
    await page.getByRole("button", { name: tt("threads.moreActions") }).click();
    await page.getByRole("menuitem", { name: tt("threads.findConnection") }).click();
    const pathSection = page.getByTestId("graph-path");
    await pathSection.getByLabel(tt("threads.pathFrom")).selectOption({
      label: tt("graph.nodeKindAndLabel", {
        value: tt("labels.workSession"),
        value2: "Browser regression fixture session",
      }),
    });
    await pathSection.getByLabel(tt("threads.pathTo")).selectOption({
      label: tt("graph.nodeKindAndLabel", { value: tt("labels.changedFiles"), value2: "README.md" }),
    });
    await pathSection.getByRole("button", { name: tt("graph.findPath") }).click();
    const steps = pathSection.getByRole("list", { name: tt("graph.connectionPath") });
    await expect(steps.getByRole("listitem")).toHaveCount(1);
    await expect(steps).toContainText("修改了 README.md");
  });

  test("shows days on the timeline, zooms into one, opens a Session, and offers the same data as a list", async ({
    page,
  }) => {
    await page.goto(`/graph/timeline?project=${projectId}`);
    const timeline = page.getByTestId("graph-timeline");
    const chart = timeline.getByRole("region", { name: tt("graph.timelineChartScrollsHorizontallyThe") });
    const day = timeline.getByTestId("timeline-day").last();
    await day.click();
    await expect(day).toHaveAttribute("aria-pressed", "true");
    await expect
      .poll(() => chart.evaluate((element) => element.scrollWidth - element.clientWidth))
      .toBeGreaterThan(100);
    await timeline
      .getByTestId("timeline-detail")
      .getByRole("button", { name: "Browser regression fixture session" })
      .first()
      .click();
    const detail = sessionPanelOf(page, tt("session.sessionDetails"));
    await expect(detail).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(detail).toBeHidden();

    await timeline.getByRole("radio", { name: tt("graph.tableView") }).click();
    const list = timeline.getByTestId("timeline-list");
    await expect(list.getByRole("button", { name: "Browser regression fixture session" }).first()).toBeVisible();
  });

  test("highlights the matched words in Session search and hides the footer on empty results", async ({ page }) => {
    await page.goto("/sessions");
    await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
    await expect(page.getByPlaceholder(tt("common.searchTitleSummaryOrEvent"))).toBeVisible();

    await page.getByLabel(tt("sessions.searchWorkHistory")).fill("regression");
    const row = page.getByTestId("session-row").filter({ hasText: "Browser regression fixture session" }).first();
    await expect(row.locator("mark").first()).toHaveText("regression");
    await expect(row.locator("mark").first()).toHaveCSS("font-weight", "600");

    await page.getByLabel(tt("sessions.searchWorkHistory")).fill("README.md");
    const fileMatch = page
      .getByTestId("session-row")
      .filter({ hasText: "Browser regression fixture session" })
      .first()
      .getByTestId("session-match");
    await expect(fileMatch).toContainText(tt("sessions.matchedField", { field: tt("labels.changedFiles") }));
    await expect(fileMatch.locator("mark")).toHaveText("README.md");

    await page.getByLabel(tt("sessions.searchWorkHistory")).fill("zz-no-such-session-text");
    await expect(page.getByText(tt("sessions.noSessionsMatchTheFilters"))).toBeVisible();
    await expect(page.getByTestId("sessions-shown")).toHaveCount(0);
  });

  test("keeps the matched word of a search excerpt inside its box on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 375, height: 800 });
    await page.goto("/sessions?q=README.md");
    const match = page
      .getByTestId("session-row")
      .filter({ hasText: "Browser regression fixture session" })
      .first()
      .getByTestId("session-match");
    const mark = match.locator("mark");
    await expect(mark).toHaveText("README.md");
    const [box, markBox] = await Promise.all([match.boundingBox(), mark.boundingBox()]);
    expect(markBox!.x).toBeGreaterThanOrEqual(box!.x - 1);
    expect(markBox!.x + markBox!.width).toBeLessThanOrEqual(box!.x + box!.width + 1);
    expect(markBox!.y + markBox!.height).toBeLessThanOrEqual(box!.y + box!.height + 1);
  });

  test("lists several Sessions without a nested scroll area on a phone", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await page.goto("/sessions");
    await expect(page.getByTestId("session-row").first()).toBeVisible();
    await expect(page.getByRole("list", { name: tt("sessions.workHistoryList") })).toHaveCount(0);
    expect(await page.getByTestId("session-row").count()).toBeGreaterThan(5);
  });

  test("keeps the Session detail short on a touch phone and drops the keyboard hint", async ({ browser }, testInfo) => {
    const { defaultBrowserType: _ignored, ...phone } = devices["iPhone 13"];
    const context = await browser.newContext({
      ...phone,
      baseURL: testInfo.project.use.baseURL,
      locale: "zh-TW",
      reducedMotion: "reduce",
    });
    const page = await context.newPage();
    await page.goto(`/sessions?session=${sessionId}`);
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    await expect(panel).toBeVisible();

    // The card holds the completion time; the other times wait in their section until asked for.
    await expect(
      panel.getByTestId("session-facts").getByText(tt("session.completedShort"), { exact: true }),
    ).toBeVisible();
    await expect(panel.getByText(tt("session.started"), { exact: true })).toBeHidden();
    await panel.locator("summary", { hasText: tt("session.sectionTiming") }).click();
    await expect(panel.getByText(tt("session.started"), { exact: true })).toBeVisible();
    await expect(panel.locator("kbd")).toHaveCount(0);
    await context.close();
  });

  test("names the J/K keys with a mouse and keeps every time one press away on desktop", async ({ page }) => {
    await page.goto(`/sessions?session=${sessionId}`);
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    await expect(page.getByTestId("shell-key-hints").locator('[data-hint="step"]')).toBeVisible();
    await panel.locator("summary", { hasText: tt("session.sectionTiming") }).click();
    await expect(panel.getByText(tt("session.started"), { exact: true })).toBeVisible();
    await expect(panel.getByText(tt("session.lastUpdated"), { exact: true })).toBeVisible();
  });

  test("starts the work graph on all projects", async ({ page }) => {
    await page.goto("/graph");
    await expect(page.getByTestId("thread-list")).toBeVisible();
    await expect(page.locator(".project-filter")).toContainText(tt("common.allProjects"));
    await expect(page).toHaveURL(/\/graph$/);
  });

  test("keeps the project chosen on the work graph after leaving the page and coming back", async ({ page }) => {
    // Projects is in the navigation's Manage menu; the graph entry has a shorter label than the page title.
    const toProjects = () => goToPage(page, "zh-TW", "projects");
    const toGraph = page.getByTestId("nav-graph");

    await page.goto(`/graph?project=${otherProjectId}`);
    await expect(page.getByTestId("thread-list")).toBeVisible();
    await toProjects();
    await expect(page).toHaveURL(/\/projects/);
    await toGraph.click();
    await expect(page).toHaveURL(new RegExp(`/graph\\?project=${otherProjectId}$`));

    await page.goto("/graph?project=all");
    await expect(page.getByTestId("thread-list")).toBeVisible();
    await toProjects();
    await expect(page).toHaveURL(/\/projects/);
    await toGraph.click();
    await expect(page).toHaveURL(/\/graph\?project=all$/);
    await page.reload();
    await expect(page).toHaveURL(/\/graph\?project=all$/);
  });

  test("shows a retry notice and still loads the work graph when the project data fails", async ({ page }) => {
    await page.route(
      (url) => ["/api/projects", "/api/dashboard"].includes(url.pathname),
      (route) => route.fulfill({ status: 500, json: { error: "Internal server error.", code: "internal_error" } }),
    );
    await page.goto("/graph");
    const notice = page.getByTestId("graph-project-data-error");
    await expect(notice).toContainText(tt("graph.couldNotLoadProjectData"));
    await expect(notice.getByRole("button", { name: tt("common.retry") })).toBeVisible();
    await expect(page.getByTestId("thread-list")).toBeVisible();
    await page.unrouteAll({ behavior: "ignoreErrors" });

    await page.goto(`/graph?project=${projectId}`);
    await expect(page.getByTestId("thread-list")).toBeVisible();
  });

  test("redirects the plural backup and deletion paths to their tabs", async ({ page }) => {
    await page.goto("/projects/backups");
    await expect(page).toHaveURL(/\/projects\/backup$/);
    await page.goto("/projects/deletions");
    await expect(page).toHaveURL(/\/projects\/deletion-audit$/);
  });

  test("labels a project folder that is not on this computer neutrally and keeps the relocate action", async ({
    page,
  }) => {
    await page.goto("/projects");
    const row = await projectRowNamed(page, "Outstanding Filter Fixture");
    await expect(row.getByText(tt("projects.folderNotOnThisComputer"))).toBeVisible();
    await expect(row.getByText(tt("projects.folderNotOnThisComputerHint"))).toHaveCount(0);
    // Ruling: the explanation belongs to the project's own column, not to the list.
    const detail = await openProject(page, "Outstanding Filter Fixture");
    await expect(detail.getByText(tt("projects.folderNotOnThisComputerHint"))).toBeVisible();
    await expect(page.getByText(tt("projects.folderNotOnThisComputerHint"))).toHaveCount(1);
    await expect(detail.getByRole("button", { name: tt("projects.relocateAction") })).toBeVisible();
  });

  test("opens personal preferences from the management list, apart from the service paths", async ({ page }) => {
    // Design change: preferences were put above the service paths; now they are a section of their own.
    await page.goto("/system-status");
    await openStatusFold(page, "autostart");
    await expect(page.getByTestId("user-service")).toBeVisible();
    await expect(page.getByTestId("preferences")).toHaveCount(0);
    await page.getByTestId("manage-preferences").click();
    await expect(page).toHaveURL(/\/system-status\?section=preferences$/);
    await expect(page.getByTestId("preferences")).toBeVisible();
    await expect(page.getByTestId("user-service")).toHaveCount(0);
  });

  test("opens changed files in the chosen editor and links a repository safely", async ({ page }) => {
    await page.goto("/system-status?section=preferences");
    await page
      .getByTestId("preferences")
      .getByLabel(tt("systemStatus.openFilesInAnEditor"))
      .selectOption({ label: "VS Code" });

    await page.goto(`/sessions?session=${sessionId}`);
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    const open = panel.getByTestId("open-in-editor").first();
    await expect(open).toHaveAttribute("href", /^vscode:\/\/file\/.+README\.md$/);
    await expect(open).toHaveAttribute("rel", "noopener noreferrer");
    await page.keyboard.press("Escape");

    await page.goto("/projects");
    const row = await openProject(page, "Browser Regression Fixture");
    await row
      .getByRole("button", { name: tt("projects.setRepositoryUrlLabel", { name: "Browser Regression Fixture" }) })
      .click();
    const dialog = page.getByRole("dialog", { name: tt("projects.repositoryUrl") });
    await dialog.getByLabel(tt("projects.url")).fill("http://example.test/repo");
    await dialog.getByRole("button", { name: tt("common.save") }).click();
    await expect(dialog).toContainText("https://");
    await dialog.getByLabel(tt("projects.url")).fill("https://example.test/fixture/repo");
    await dialog.getByRole("button", { name: tt("common.save") }).click();
    await expect(dialog).toBeHidden();
    const link = row.getByRole("link", { name: "https://example.test/fixture/repo" });
    await expect(link).toHaveAttribute("rel", "noopener noreferrer");

    // Leave the shared fixture as it was for later tests.
    await page.goto("/system-status?section=preferences");
    await page
      .getByTestId("preferences")
      .getByLabel(tt("systemStatus.openFilesInAnEditor"))
      .selectOption({ label: tt("labels.none") });
  });

  test("reads grouped architecture cards, sources, local relations and authored paths under CSP @cross-browser", async ({
    page,
    browserName,
  }) => {
    test.setTimeout(90_000);
    const cspMessages: string[] = [];
    page.on("console", (message) => {
      if (/content security policy|refused to apply inline style/i.test(message.text()))
        cspMessages.push(message.text());
    });
    const maliciousLabel = "API <img src=x onerror=alert(1)>";
    const diagramSessionId = withAgentStore((store) => {
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: `architecture-${process.pid}`,
        title: "Architecture reader fixture",
        summary: "Grouped architecture snapshot",
        changedFiles: [],
        verification: { status: "passed" },
        diagrams: [
          {
            title: "WorkLog architecture",
            kind: "architecture",
            formatVersion: 1,
            source: JSON.stringify({
              version: 1,
              nodes: [
                {
                  id: "web",
                  label: "Web UI",
                  groupId: "client",
                  description: "Displays saved Sessions",
                  position: { x: 40, y: 80 },
                  source: { path: "apps/web/src/App.vue", line: 1 },
                },
                {
                  id: "mcp",
                  label: "MCP",
                  groupId: "client",
                  description: "Validates Agent writes",
                  position: { x: 40, y: 260 },
                },
                {
                  id: "api",
                  label: maliciousLabel,
                  groupId: "server",
                  description: "REST routes and policy",
                  position: { x: 340, y: 80 },
                  source: { path: "apps/server/src/server.ts", line: 22 },
                },
                { id: "schema", label: "Input schema", groupId: "server", position: { x: 340, y: 260 } },
                { id: "store", label: "Diagram service", groupId: "storage", position: { x: 640, y: 80 } },
                { id: "db", label: "SQLite", groupId: "storage", position: { x: 640, y: 260 } },
              ],
              groups: [
                { id: "client", label: "Client" },
                { id: "server", label: "Server" },
                { id: "storage", label: "Storage" },
              ],
              edges: [
                { id: "request", from: "web", to: "api", label: "read" },
                { id: "agent", from: "mcp", to: "schema", label: "validate" },
                { id: "validate", from: "api", to: "schema", label: "validate" },
                { id: "save", from: "schema", to: "store", label: "persist" },
                { id: "write", from: "store", to: "db", label: "transaction" },
              ],
              paths: [{ id: "save", label: "Save snapshot", edgeIds: ["agent", "save", "write"] }],
            }),
          },
        ],
      });
      if (result.outcome !== "finalized") throw new Error("Expected architecture fixture");
      return result.session.id;
    });
    const response = await page.goto(`/sessions?session=${diagramSessionId}`);
    expect(response?.headers()["content-security-policy"]).toContain("script-src 'self'");
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    await panel.locator("summary", { hasText: tt("common.diagram") }).click();
    const embedded = panel.getByTestId("session-diagram").filter({ hasText: "WorkLog architecture" });
    const expand = embedded.getByRole("button", { name: tt("session.expandDiagram") });
    await expand.click();
    const reader = page.getByRole("dialog", { name: tt("session.diagramReader") });
    const canvas = reader.getByRole("region", { name: tt("session.diagramCanvas", { title: "WorkLog architecture" }) });
    const inspect = (label: string) => canvas.getByRole("button", { name: nameStartingWith(label) });
    await expect(canvas.locator(".architecture__node")).toHaveCount(6);
    await expect(canvas.locator("foreignObject, img, script, style")).toHaveCount(0);
    await inspect("Web UI").focus();
    await page.keyboard.press("Enter");
    const details = reader.getByRole("complementary", { name: tt("session.architectureNodeDetails") });
    await expect(details).toContainText("apps/web/src/App.vue");
    await expect(details).toContainText(tt("session.architectureSourceLine", { line: 1 }));
    await reader.getByRole("combobox", { name: tt("session.architectureGroups") }).selectOption("server");
    await expect(canvas.locator(".architecture__node")).toHaveCount(2);
    await inspect(maliciousLabel).click();
    await expect(details).toContainText("REST routes and policy");
    await expect(details).toContainText("apps/server/src/server.ts");
    await details.getByRole("button", { name: tt("session.architectureLocalView") }).click();
    await expect(canvas.locator(".architecture__node")).toHaveCount(3);
    await expect(inspect("Web UI")).toBeVisible();
    await reader
      .getByRole("button", { name: tt("session.architectureOverview"), exact: true })
      .last()
      .click();
    await reader.getByRole("combobox", { name: tt("session.authoredPath") }).selectOption("save");
    await expect(canvas.locator(".architecture__node")).toHaveCount(6);
    await expect(reader.locator(".architecture__path li")).toHaveCount(4);
    await expect(canvas.locator(".architecture__edge.is-on-path")).toHaveCount(3);
    await expect(reader.locator(".architecture__path")).toContainText(tt("session.authoredPathNote"));
    await inspect("Diagram service").click();
    await details.getByRole("button", { name: tt("session.architectureLocalView") }).click();
    await expect(canvas.locator(".architecture__node")).toHaveCount(3);
    await expect(reader.locator(".architecture__path")).toHaveCount(0);
    await reader
      .getByRole("button", { name: tt("session.architectureOverview"), exact: true })
      .last()
      .click();
    await expect(canvas.locator(".architecture__node")).toHaveCount(6);
    const beforeClose = await canvas.evaluate((element) => element.clientWidth);
    await details.getByRole("button", { name: tt("session.closeArchitectureInspector") }).click();
    await expect(details).toBeHidden();
    await expect.poll(() => canvas.evaluate((element) => element.clientWidth)).toBeGreaterThan(beforeClose);
    await reader.getByRole("button", { name: tt("session.architectureNodeDetails"), exact: true }).click();
    await inspect("Web UI").click();
    await reader.getByRole("button", { name: tt("session.actualDiagramSize") }).click();
    await expect(reader.locator("output")).toHaveText(tt("session.diagramZoom", { percent: 100 }));
    await reader.getByRole("button", { name: tt("session.zoomIn"), exact: true }).click();
    await canvas.focus();
    const beforeKey = await canvas.evaluate((element) => element.scrollLeft);
    await page.keyboard.press("ArrowRight");
    await expect.poll(() => canvas.evaluate((element) => element.scrollLeft)).toBeGreaterThan(beforeKey);
    const box = await canvas.boundingBox();
    if (!box) throw new Error("Missing canvas bounds");
    const beforeDrag = await canvas.evaluate((element) => element.scrollLeft);
    await page.mouse.move(box.x + 8, box.y + 8);
    await page.mouse.down();
    await page.mouse.move(box.x + 56, box.y + 8);
    await page.mouse.up();
    await expect.poll(() => canvas.evaluate((element) => element.scrollLeft)).toBeLessThan(beforeDrag);
    await canvas.focus();
    await page.keyboard.press("0");
    await expect.poll(() => canvas.evaluate((element) => element.scrollLeft)).toBe(0);
    await page.keyboard.press("Escape");
    await expect(reader).toBeHidden();
    await expect(expand).toBeFocused();
    await expand.click();
    await page.reload();
    await expect(reader).toBeVisible();
    await page.setViewportSize({ width: 1440, height: 1000 });
    const resize = reader.getByRole("separator", { name: tt("ui.resize", { label: tt("session.diagramReader") }) });
    await resize.press("Home");
    await expect(reader.locator(".architecture__groups")).toBeVisible();
    // Modal activation can move focus after reload; target the resize control for every key.
    for (let step = 0; step < 22; step++) await resize.press("ArrowRight");
    await expect.poll(async () => (await reader.boundingBox())?.width).toBeLessThan(640);
    await expect(reader.locator(".architecture__groups")).toBeHidden();
    expect(await canvas.evaluate((element) => element.clientWidth)).toBeGreaterThan(300);
    await expect(canvas.locator(".architecture__node")).toHaveCount(6);
    await resize.press("Home");
    await expect(reader.locator(".architecture__groups")).toBeVisible();
    for (const [width, locale] of [
      [1440, "zh-TW"],
      [960, "en-US"],
      [375, "en-US"],
      [375, "zh-TW"],
    ] as const) {
      await page.setViewportSize({ width, height: 1000 });
      await page.evaluate((locale) => localStorage.setItem("work-intelligence:locale", locale), locale);
      await page.reload();
      const localized = page.getByRole("dialog", { name: textIn(locale, "session.diagramReader") });
      await expect(localized.getByRole("region").locator(".architecture__node")).toHaveCount(6);
      await localized
        .getByRole("region")
        .getByRole("button", { name: nameStartingWith("Web UI") })
        .click();
      expect(await localized.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      const axe = await new AxeBuilder({ page })
        .include(`[aria-label="${textIn(locale, "session.diagramReader")}"]`)
        .analyze();
      expect(axe.violations).toEqual([]);
      if (browserName !== "webkit")
        await page.screenshot({ path: test.info().outputPath(`architecture-${width}-${locale}.png`) });
    }
    await page.setViewportSize({ width: 1440, height: 1000 });
    await page.route(`**/api/sessions/${diagramSessionId}`, async (route) => {
      const fetched = await route.fetch();
      const body = await fetched.json();
      body.diagrams[0].formatVersion = 99;
      body.diagrams[0].source = '<script>alert("untrusted")</script>';
      await route.fulfill({ response: fetched, json: body });
    });
    await page.reload();
    await expect(reader.locator("pre")).toContainText('<script>alert("untrusted")</script>');
    await expect(reader.locator("script, .architecture__canvas")).toHaveCount(0);
    // A background read can still be in its handler when Playwright disposes the fetched responses.
    await page.unrouteAll({ behavior: "ignoreErrors" });
    expect(cspMessages).toEqual([]);
  });

  test("keeps 200 architecture nodes usable with bounded selection cost @cross-browser", async ({
    page,
    browserName,
  }) => {
    test.setTimeout(60_000);
    const id = withAgentStore((store) => {
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: `architecture-bound-${process.pid}`,
        title: "Architecture bound fixture",
        summary: "200 synthetic nodes",
        changedFiles: [],
        verification: { status: "passed" },
        diagrams: [
          {
            title: "200 synthetic nodes",
            kind: "architecture",
            formatVersion: 1,
            source: JSON.stringify({
              version: 1,
              nodes: Array.from({ length: 200 }, (_, index) => ({ id: `n${index}`, label: `Node ${index}` })),
              edges: Array.from({ length: 199 }, (_, index) => ({
                id: `e${index}`,
                from: `n${index}`,
                to: `n${index + 1}`,
              })),
            }),
          },
        ],
      });
      if (result.outcome !== "finalized") throw new Error("Expected bound fixture");
      return result.session.id;
    });
    await page.goto(`/sessions?session=${id}`);
    await sessionPanelOf(page, tt("session.sessionDetails"))
      .locator("summary", { hasText: tt("common.diagram") })
      .click();
    await sessionPanelOf(page, tt("session.sessionDetails"))
      .getByRole("button", { name: tt("session.expandDiagram") })
      .click();
    const reader = page.getByRole("dialog", { name: tt("session.diagramReader") });
    await expect(reader.locator(".architecture__node")).toHaveCount(200);
    const samples = await reader.evaluate(async (element) => {
      const buttons = [...element.querySelectorAll<HTMLButtonElement>(".architecture__node")];
      let changes = 0;
      const observer = new MutationObserver((records) => void (changes += records.length));
      observer.observe(document, { attributes: true, characterData: true, childList: true, subtree: true });
      const results: Array<{ ms: number; changes: number }> = [];
      for (const index of [0, 50, 100, 150, 199]) {
        changes = 0;
        const start = performance.now();
        buttons[index]!.click();
        await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
        results.push({ ms: performance.now() - start, changes });
      }
      observer.disconnect();
      return results;
    });
    const [first, ...later] = samples;
    // The first selection dims each of the 199 connections once. A later one changes the two selected nodes, their
    // connections and the panel beside them, not the rest of the diagram.
    expect(first!.changes).toBeLessThan(200 + 199);
    for (const { changes } of later) expect(changes).toBeLessThan(100);
    const median = samples.map(({ ms }) => ms).sort((a, b) => a - b)[Math.floor(samples.length / 2)]!;
    // Only a page that stops answering: a selection takes 30 to 100 ms.
    expect(median).toBeLessThan(2_000);
    await test.info().attach("architecture-selection-cost", {
      body: JSON.stringify({
        browserName,
        nodes: 200,
        samples,
        median,
        measurement: "programmatic selection to two frames; not input latency or FPS",
      }),
      contentType: "application/json",
    });
    await reader.getByRole("button", { name: tt("session.actualDiagramSize") }).click();
    await reader
      .getByRole("region")
      .getByRole("button", { name: nameStartingWith("Node 199") })
      .click();
    await expect(reader.getByRole("complementary")).toContainText("Node 199");
    await reader
      .getByRole("complementary")
      .getByRole("button", { name: tt("session.architectureLocalView") })
      .click();
    await expect(reader.locator(".architecture__node")).toHaveCount(2);
  });

  test("reads historical Mermaid as escaped source, copies/downloads it and preserves lifecycle under CSP @cross-browser", async ({
    page,
    browserName,
  }) => {
    test.setTimeout(60_000);
    const cspMessages: string[] = [];
    const scriptRequests: string[] = [];
    page.on("console", (message) => {
      if (/content security policy|refused to apply inline style/i.test(message.text()))
        cspMessages.push(message.text());
    });
    page.on("request", (request) => {
      if (request.resourceType() === "script") scriptRequests.push(request.url());
    });
    const source = 'flowchart LR\n Hive --> Jar\n %% <img src=x onerror="window.legacyExecuted=true">';
    const id = withAgentStore((store) => {
      // Import a historical bundle: the current writer only accepts native architecture snapshots.
      const fixture = new WorkIntelligenceStore(":memory:");
      try {
        const project = fixture.addProject("Legacy diagram fixture", projectRoot);
        fixture.updateProject(project.id, { status: "tracked" });
        const saved = fixture.finalizeSession({
          projectRoot,
          idempotencyKey: `legacy-source-${process.pid}`,
          title: "Legacy source fixture",
          summary: "Historical diagram imported without conversion.",
          changedFiles: [],
          verification: { status: "passed" },
          diagrams: [
            {
              title: "E2E historical flow",
              kind: "architecture",
              formatVersion: 1,
              source: JSON.stringify({ version: 1, nodes: [{ id: "hive", label: "Hive" }] }),
            },
          ],
        });
        if (saved.outcome !== "finalized") throw new Error("Expected fixture Session");
        const bundle = fixture.exportProjectData({ projectIds: [project.id] });
        for (const row of bundle.tables.session_diagrams) {
          row.kind = "mermaid";
          row.source = source;
          delete row.format_version;
        }
        store.importProjectData({ bundle, remap: [] });
        return saved.session.id;
      } finally {
        fixture.close();
      }
    });
    const response = await page.goto(`/sessions?session=${id}`);
    expect(response?.headers()["content-security-policy"]).toContain("style-src-elem 'self'");
    const panel = sessionPanelOf(page, tt("session.sessionDetails"));
    await panel.locator("summary", { hasText: tt("common.diagram") }).click();
    const flow = panel.getByTestId("session-diagram").filter({ hasText: "E2E historical flow" });
    await expect(flow).toContainText(tt("session.legacyMermaidSource"));
    const expand = flow.getByRole("button", { name: tt("session.expandDiagram") });
    await expand.click();
    const reader = page.getByRole("dialog", { name: tt("session.diagramReader") });
    await expect(reader.locator("pre")).toHaveText(source);
    await expect(reader.locator("img, script, pre svg")).toHaveCount(0);
    expect(await page.evaluate(() => "legacyExecuted" in window)).toBe(false);
    await expect(page).toHaveURL(/diagram=/);
    await page.evaluate(() => {
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async (text: string) => {
            document.documentElement.dataset.copiedSource = text;
          },
        },
      });
    });
    await reader.getByRole("button", { name: tt("session.copyDiagramSource") }).click();
    await expect.poll(() => page.locator("html").getAttribute("data-copied-source")).toBe(source);
    await expect(page.getByText(tt("session.diagramSourceCopied"), { exact: true })).toBeVisible();
    await page.evaluate(() =>
      Object.defineProperty(navigator, "clipboard", {
        configurable: true,
        value: {
          writeText: async () => {
            throw new Error("Fixture clipboard denied");
          },
        },
      }),
    );
    await reader.getByRole("button", { name: tt("session.copyDiagramSource") }).click();
    await expect(page.getByText("Fixture clipboard denied", { exact: true })).toBeVisible();
    await expect(reader.locator("pre")).toHaveText(source);
    const downloadPromise = page.waitForEvent("download");
    await reader.getByRole("button", { name: tt("session.downloadDiagramSource") }).click();
    const download = await downloadPromise;
    expect(download.suggestedFilename()).toMatch(/\.mmd$/);
    const downloaded = await download.path();
    if (!downloaded) throw new Error("Missing source download");
    expect(readFileSync(downloaded, "utf8")).toBe(source);
    await page.keyboard.press("Escape");
    await expect(reader).toBeHidden();
    await expect(expand).toBeFocused();
    await expand.click();
    await page.reload();
    await expect(reader.locator("pre")).toHaveText(source);
    for (const [width, locale] of [
      [1440, "zh-TW"],
      [960, "en-US"],
      [375, "en-US"],
      [375, "zh-TW"],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((locale) => localStorage.setItem("work-intelligence:locale", locale), locale);
      await page.reload();
      const localized = page.getByRole("dialog", { name: textIn(locale, "session.diagramReader") });
      await expect(localized.locator("pre")).toHaveText(source);
      await expect(localized.getByRole("button", { name: textIn(locale, "session.copyDiagramSource") })).toBeVisible();
      expect(await localized.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
      if (browserName !== "webkit")
        await page.screenshot({ path: test.info().outputPath(`legacy-source-${width}-${locale}.png`) });
    }
    const violations = await new AxeBuilder({ page })
      .include('[aria-label="' + tt("session.diagramReader") + '"]')
      .analyze();
    expect(violations.violations).toEqual([]);
    await reader.getByRole("button", { name: tt("session.backToSession") }).click();
    await expect(reader).toBeHidden();
    await panel.getByRole("button", { name: tt("session.voidDiagram") }).click();
    const dialog = page.getByRole("dialog", { name: tt("session.voidDiagram") });
    await dialog.getByLabel(tt("session.reasonLabel")).fill("E2E: historic snapshot.");
    await dialog.getByRole("button", { name: tt("common.void") }).click();
    await expect(dialog).toBeHidden();
    await expect(panel).toContainText(tt("session.reasonValue", { reason: "E2E: historic snapshot." }));
    await panel.getByRole("button", { name: tt("session.restoreDiagram") }).click();
    const restore = page.getByRole("dialog", { name: tt("session.restoreThisDiagram") });
    await restore.getByRole("button", { name: tt("session.restore"), exact: true }).click();
    await expect(restore).toBeHidden();
    await expect(flow).toContainText(tt("session.legacyMermaidSource"));
    const saved = withAgentStore((store) => store.getSessionDetail(id)?.diagrams[0]);
    expect(saved).toMatchObject({ kind: "mermaid", formatVersion: 1, source });
    expect(saved?.voided).toBeUndefined();
    expect(scriptRequests.some((url) => /mermaid|katex|cytoscape|flowDiagram|sequenceDiagram/i.test(url))).toBe(false);
    expect(cspMessages).toEqual([]);
  });

  test("confirms backup deletion using only keyboard navigation @keyboard", async ({ page, request }) => {
    await postJson(request, "/api/backups", {});
    await page.goto("/projects/backup");

    const backups = page.getByRole("region", { name: tt("projects.dataBackup") });
    const deleteTrigger = backups.getByRole("button", { name: ttPattern("projects.deleteBackup") }).first();
    await expect(deleteTrigger).toBeVisible();

    // Design change: the management list (one tab stop per project and section) now precedes the
    // pane, so the walk is the former 60 stops plus one per list entry, not a fixed number.
    const listStops = await page.locator("[data-manage-item]").count();
    let triggerFocused = false;
    for (let index = 0; index < 60 + listStops; index += 1) {
      if (await deleteTrigger.evaluate((element) => element === document.activeElement)) {
        triggerFocused = true;
        break;
      }
      await page.keyboard.press("Tab");
    }
    expect(triggerFocused).toBe(true);
    await page.keyboard.press("Enter");

    const confirmation = page.getByRole("dialog", { name: ttPattern("projects.deleteBackupConfirm") });
    const cancelButton = confirmation.getByRole("button", { name: tt("common.cancel") });
    const deleteButton = confirmation.getByRole("button", { name: tt("projects.deleteBackupPermanently") });
    await expect(confirmation).toBeVisible();
    await expect(cancelButton).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(deleteButton).toBeFocused();
    await page.keyboard.press("Enter");

    await expect(page.getByText(ttPattern("projects.deletedBackup"))).toBeVisible();
    await expect(backups).toContainText(tt("projects.noBackupsYet"));
  });

  test("manages backups from the projects page and explains how to move the database", async ({ page, request }) => {
    await page.goto("/projects/backup");
    const backups = page.getByRole("region", { name: tt("projects.dataBackup") });
    await expect(backups).toContainText(tt("projects.exportAllData"));
    const guide = backups.getByTestId("backup-purpose-guide");
    await expect(guide).toContainText(tt("projects.purposeMoveLead"));
    await expect(guide).toContainText(tt("projects.purposeRestoreLead"));
    await expect(backups.getByRole("button", { name: tt("projects.chooseFile") })).toBeVisible();
    await expect(backups.getByLabel(tt("projects.importFile"))).toBeHidden();
    await expect(backups.getByText("pnpm db:restore")).toBeHidden();
    await backups.getByText(tt("projects.advancedRestoreWithCommand")).click();
    await expect(backups.getByText("pnpm db:restore")).toBeVisible();
    await backups.getByRole("button", { name: tt("projects.backUpNow") }).click();
    await expect(page.getByText(tt("projects.backedUpTheCurrentData"))).toBeVisible();
    const listResponse = await request.get("/api/backups");
    expect(listResponse.ok()).toBeTruthy();
    const backupList = (await listResponse.json()) as {
      backups: Array<{ fileName: string; kind: string; bytes: number }>;
    };
    expect(backupList.backups).toHaveLength(1);
    const [backup] = backupList.backups;
    expect(backup?.kind).toBe("manual");
    expect(backup?.bytes).toBeGreaterThan(0);
    const fileName = backup?.fileName ?? "";
    // Design change: file names are in the collapsed section about how backups are kept.
    await backups.getByText(tt("manage.howBackupsAreKept")).click();
    await expect(backups.getByText(fileName, { exact: true })).toBeVisible();
    await expect(backups).toContainText(ttPattern("projects.folderAutomaticBackupsAreKept", { length: 1 }));

    await backups.getByRole("button", { name: tt("projects.deleteBackup", { fileName }) }).click();
    const confirmation = page.getByRole("dialog", { name: tt("projects.deleteBackupConfirm", { fileName }) });
    await expect(confirmation).toContainText(tt("projects.kind", { value: tt("labels.manual") }));
    await expect(confirmation).toContainText(tt("projects.thisIsTheOnlyBackup"));
    await confirmation.getByRole("button", { name: tt("projects.deleteBackupPermanently") }).click();
    await expect(page.getByText(tt("projects.deletedBackup", { fileName }))).toBeVisible();
    await expect(backups).toContainText(tt("projects.noBackupsYet"));
    await expectNoHorizontalOverflow(page);
  });

  test("exports one project and previews an idempotent import", async ({ page }) => {
    await page.goto("/projects/backup");
    const backups = page.getByRole("region", { name: tt("projects.dataBackup") });
    // No project chosen yet: nothing to export, and not every project.
    await expect(backups.getByRole("button", { name: tt("common.export"), exact: true })).toBeDisabled();
    await backups.getByRole("searchbox", { name: tt("projectExport.search") }).fill("Browser Regression Fixture");
    await backups.getByRole("checkbox", { name: "Browser Regression Fixture", exact: true }).check();

    const downloadPromise = page.waitForEvent("download");
    await backups.getByRole("button", { name: tt("projectExport.export", { count: 1 }) }).click();
    const download = await downloadPromise;
    const downloadPath = await download.path();
    expect(downloadPath).toBeTruthy();
    const exported = readFileSync(downloadPath ?? "");
    const bundle = JSON.parse(exported.toString("utf8")) as {
      scope: { projectIds: string[] };
      tables: { projects: Array<{ id: string }> };
    };
    expect(bundle.scope).toEqual({ projectIds: [projectId] });
    expect(bundle.tables.projects).toHaveLength(1);

    const withOrphan = JSON.parse(exported.toString("utf8")) as {
      tables: { sessions: Array<Record<string, unknown>> };
    };
    const orphanId = "e2e-orphan-session";
    withOrphan.tables.sessions.push({
      ...withOrphan.tables.sessions[0],
      id: orphanId,
      idempotency_key: orphanId,
      project_id: "e2e-project-not-in-file",
    });
    await backups.getByLabel(tt("projects.importFile")).setInputFiles({
      name: "orphan.json",
      mimeType: "application/json",
      buffer: Buffer.from(JSON.stringify(withOrphan)),
    });
    const conflictGroups = backups.getByTestId("project-import-conflict-groups");
    await expect(conflictGroups).toContainText(tt("projects.conflictCategoryMissingParent"));
    await expect(conflictGroups).toContainText(orphanId);
    const blocked = backups.getByTestId("project-import-blocked");
    await expect(blocked).toContainText(tt("projects.blockedByConflicts"));
    await expect(backups.getByRole("button", { name: tt("projects.confirmAndImport") })).toHaveCount(0);
    await expect(backups.getByRole("button", { name: tt("projects.finishImport") })).toHaveCount(0);
    await expect(backups.getByText(tt("projects.importNewerWinsHint"))).toBeVisible();

    await page.setViewportSize({ width: 1280, height: 500 });
    await backups.getByLabel(tt("projects.importFile")).setInputFiles({
      name: download.suggestedFilename(),
      mimeType: "application/json",
      buffer: exported,
    });
    const preview = backups.getByTestId("project-import-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toBeFocused();
    await expect.poll(async () => (await preview.boundingBox())?.y ?? Infinity).toBeLessThan(250);
    await expect(backups.getByTestId("project-import-file-name")).toHaveText(download.suggestedFilename());
    await expect(preview).toContainText("Browser Regression Fixture");
    const expectedProjectRoot = process.platform === "win32" ? projectRoot.toLowerCase() : projectRoot;
    await expect(preview.getByTestId("project-import-selected-projects")).toContainText(expectedProjectRoot);
    await expect(preview.getByTestId("project-import-selected-projects")).toContainText(
      tt("projects.matchedAnExistingProject"),
    );
    await expect(preview.getByTestId("project-import-additions")).toContainText(tt("common.added"));
    await expect(preview.getByTestId("project-import-skipped")).toContainText(tt("projects.skipped"));
    await expect(preview.getByTestId("project-import-conflicts")).toContainText(tt("projects.conflicts"));
    await expect(preview.getByTestId("project-import-skipped")).toContainText(tt("projects.skippedMeaning"));

    await expect(preview.getByTestId("project-import-nothing")).toContainText(tt("projects.nothingToImport"));
    await expect(preview.getByRole("button", { name: tt("projects.confirmAndImport") })).toHaveCount(0);
    await preview.getByTestId("project-import-breakdown").getByText(tt("projects.breakdownByRecordType")).click();
    await expect(preview.getByTestId("project-import-breakdown")).toContainText(tt("labels.dataTable.projects"));
    await preview.getByRole("button", { name: tt("projects.finishImport") }).click();
    await expect(preview).toBeHidden();
    await expect(backups.getByRole("button", { name: tt("projects.chooseFile") })).toBeFocused();
    await expect(backups.getByTestId("project-import-file-name")).toHaveText(tt("projects.noFileChosen"));
    await expect(backups).not.toContainText(tt("labels.beforeProjectDataImport"));
    for (const width of [1440, 960, 375]) {
      await page.setViewportSize({ width, height: 900 });
      await expectNoHorizontalOverflow(page);
    }
  });

  test("accepts a dropped .json file and rejects other files", async ({ page, request }) => {
    const exportResponse = await request.post("/api/export", { data: { projectIds: [projectId] } });
    expect(exportResponse.ok()).toBeTruthy();
    const exported = await exportResponse.text();
    await page.goto("/projects/backup");
    const backups = page.getByRole("region", { name: tt("projects.dataBackup") });
    const dropzone = backups.getByTestId("project-import-dropzone");

    const drop = async (name: string, type: string, content: string): Promise<void> => {
      const dataTransfer = await page.evaluateHandle(
        ({ name, type, content }) => {
          const transfer = new DataTransfer();
          transfer.items.add(new File([content], name, { type }));
          return transfer;
        },
        { name, type, content },
      );
      await dropzone.dispatchEvent("dragover", { dataTransfer });
      await dropzone.dispatchEvent("drop", { dataTransfer });
    };

    await drop("notes.txt", "text/plain", "hello");
    await expect(backups).toContainText(tt("projects.importFileMustBeJson"));
    await expect(backups.getByTestId("project-import-preview")).toHaveCount(0);

    await drop("dropped.json", "application/json", exported);
    const preview = backups.getByTestId("project-import-preview");
    await expect(preview).toBeVisible();
    await expect(preview).toBeFocused();
    await expect(backups.getByTestId("project-import-file-name")).toHaveText("dropped.json");

    await drop("notes.txt", "text/plain", "hello");
    await expect(backups).toContainText(tt("projects.importFileMustBeJson"));
    await expect(preview).toBeVisible();
    await expect(backups.getByTestId("project-import-file-name")).toHaveText("dropped.json");

    const outside = await page.evaluate(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["{}"], "outside.json", { type: "application/json" }));
      const event = new DragEvent("drop", { dataTransfer: transfer, cancelable: true, bubbles: true });
      document.body.dispatchEvent(event);
      return event.defaultPrevented;
    });
    expect(outside).toBe(true);

    const two = await page.evaluateHandle(() => {
      const transfer = new DataTransfer();
      transfer.items.add(new File(["{}"], "one.json", { type: "application/json" }));
      transfer.items.add(new File(["{}"], "two.json", { type: "application/json" }));
      return transfer;
    });
    await dropzone.dispatchEvent("drop", { dataTransfer: two });
    await expect(backups).toContainText(tt("projects.importOneFileOnly"));
    await expect(preview).toBeVisible();
  });

  test("previews missing portable project roots, picks locations, and confirms matching siblings", async ({ page }) => {
    const databasePath = process.env.WORK_INTELLIGENCE_E2E_DB;
    if (!databasePath) throw new Error("The E2E database path is not configured.");
    const root = makeTemporaryDirectory("work-intelligence-e2e-portable-locations-");
    const targetParent = makeTemporaryDirectory("work-intelligence-e2e-target-projects-");
    const alphaTarget = join(targetParent, "round6-alpha");
    const betaTarget = join(targetParent, "round6-beta");
    const sourceParent = join(root, "old-computer");
    const alphaSource = join(sourceParent, "round6-alpha");
    const betaSource = join(sourceParent, "round6-beta");
    mkdirSync(alphaTarget);
    mkdirSync(betaTarget);
    const secretFileContent = "folder-picker-preview-must-not-read-this-file";
    writeFileSync(join(alphaTarget, "private.txt"), secretFileContent, "utf8");

    // The file of another computer: projects deleted here would be remembered, and an import would leave them out.
    const otherComputer = new WorkIntelligenceStore(":memory:");
    const alpha = otherComputer.addProject("Round 6 Alpha Fixture", alphaSource);
    const beta = otherComputer.addProject("Round 6 Beta Fixture", betaSource);
    const exported = otherComputer.exportProjectData({ projectIds: [alpha.id, beta.id] });
    otherComputer.close();

    try {
      await page.route("**/api/system/pick-folder", (route) =>
        route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ outcome: "folder_picked", path: alphaTarget, name: "round6-alpha" }),
        }),
      );
      await page.goto("/projects/backup");
      const backups = page.getByRole("region", { name: tt("projects.dataBackup") });
      await backups.getByLabel(tt("projects.importFile")).setInputFiles({
        name: "missing-project-roots.json",
        mimeType: "application/json",
        buffer: Buffer.from(JSON.stringify(exported)),
      });

      const preview = backups.getByTestId("project-import-preview");
      await expect(preview).toBeVisible();
      const projects = preview.getByTestId("project-import-selected-projects");
      // The exported root is the stored canonical key, which is case-folded on Windows; the picked target below keeps
      // the spelling the folder picker returned.
      await expect(projects).toContainText(canonicalizeProjectRoot(alphaSource));
      await expect(projects).toContainText(tt("projects.thisFolderWasNotFound"));
      await expect(projects).not.toContainText(secretFileContent);

      await projects
        .getByRole("button", { name: tt("projects.chooseANewLocationFor", { name: "Round 6 Alpha Fixture" }) })
        .click();
      const siblingConfirmation = page.getByRole("dialog", { name: tt("projects.applyOtherProjectsLocations") });
      await expect(siblingConfirmation).toContainText(tt("projects.otherProjectsAlsoHaveA", { length: 1 }));
      await siblingConfirmation.getByRole("button", { name: tt("projects.applyToAll") }).click();
      await expect(projects).toContainText(alphaTarget);
      await expect(projects).toContainText(betaTarget);
      await expect(projects).toContainText(tt("projects.folderFound"));

      await preview.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
      const confirmation = page.getByRole("dialog", { name: tt("projects.confirmProjectDataImport") });
      await confirmation.getByRole("button", { name: tt("projects.import"), exact: true }).click();
      const result = backups.getByTestId("project-import-result");
      await expect(result).toContainText(ttPattern("projects.importFinishedAddedSkippedIn"));
      await expect(result).toBeFocused();
      await expect(preview).toBeHidden();
      const projectListLink = result.getByRole("link", { name: tt("projects.goToProjectList") });
      await expect(projectListLink).toHaveAttribute("href", "/projects/registry");
      await projectListLink.click();
      await expect(page).toHaveURL(/\/projects\/registry$/);
      await page.getByTestId("manage-backup").click();
      await expect(backups.getByTestId("project-import-result")).toHaveCount(0);

      const verifyDb = new DatabaseSync(databasePath, { timeout: 5_000 });
      try {
        // The import stores the canonical root key (case-folded on Windows); it is identical to the picked path on Linux.
        expect(verifyDb.prepare("SELECT root_path, status FROM projects WHERE id = ?").get(alpha.id)).toEqual({
          root_path: canonicalizeProjectRoot(alphaTarget),
          status: "paused",
        });
        expect(verifyDb.prepare("SELECT root_path, status FROM projects WHERE id = ?").get(beta.id)).toEqual({
          root_path: canonicalizeProjectRoot(betaTarget),
          status: "paused",
        });
      } finally {
        verifyDb.close();
      }
      await page.unroute("**/api/system/pick-folder");
    } finally {
      const cleanupDb = new DatabaseSync(databasePath, { timeout: 5_000 });
      try {
        cleanupDb.prepare("DELETE FROM projects WHERE id = ? OR id = ?").run(alpha.id, beta.id);
      } finally {
        cleanupDb.close();
      }
      rmSync(root, { recursive: true, force: true });
      rmSync(targetParent, { recursive: true, force: true });
      await page.unroute("**/api/system/pick-folder");
    }
  });

  test("asks for consent before a project starts being tracked", async ({ page, request }) => {
    await postJson(request, "/api/projects", { name: "Consent Fixture", rootPath: `${projectRoot}/e2e` });
    await page.goto("/projects");
    await openProject(page, "Consent Fixture");
    const status = page.getByRole("radiogroup", {
      name: tt("projects.updateTheTrackingStatusOf", { name: "Consent Fixture" }),
    });
    const unregistered = status.getByRole("radio", { name: tt("manage.recordUnregistered") });
    await expect(unregistered).toBeChecked();
    await status.getByRole("radio", { name: tt("manage.recordOn") }).click();
    const consent = page.getByRole("dialog", { name: ttPattern("projects.switchToTracked") });
    await expect(consent).toBeVisible();
    await consent.getByRole("button", { name: tt("common.cancel") }).click();
    await expect(consent).toBeHidden();
    await expect(unregistered).toBeChecked();
  });

  test("requires the exact project name and reports the pre-deletion backup", async ({ page, request }) => {
    const workspace = makeTemporaryDirectory("work-intelligence-delete-workspace-");
    const sentinel = join(workspace, "keep-this-file.txt");
    writeFileSync(sentinel, "Workspace files are outside WorkLog deletion.", "utf8");
    const name = "Permanent Delete E2E Fixture";
    try {
      const project = await postJson<ProjectRecord>(request, "/api/projects", { name, rootPath: workspace });
      await page.goto("/projects");
      const row = await openProject(page, name);
      await row.getByRole("button", { name: tt("projects.permanentlyDelete", { name }) }).click();

      const dialog = page.getByRole("dialog", { name: tt("projects.permanentlyDeleteProjectData") });
      await expect(dialog).toContainText(tt("projects.aFullDatabaseBackupIs"));
      await expect(dialog).toContainText(tt("projects.deletionHappensOnlyAfterA", { name }));
      const confirmation = dialog.getByLabel(tt("projects.typeTheProjectNameTo"));
      await expect(confirmation).toHaveAccessibleDescription(tt("projects.typeToConfirmPermanentDeletion", { name }));
      const deleteButton = dialog.getByRole("button", { name: tt("projects.deletePermanently"), exact: true });
      await confirmation.fill("Wrong name");
      await expect(deleteButton).toBeDisabled();
      await confirmation.fill(name);
      await expect(deleteButton).toBeEnabled();
      await deleteButton.click();

      const success = page.getByText(ttPattern("projects.projectPermanentlyDeletedPreDeletion"));
      await expect(success).toBeVisible();
      const backupReminder = page
        .getByRole("status")
        .filter({ hasText: ttPattern("projects.projectDataDeletedTheBackup") });
      await expect(backupReminder).toContainText(ttPattern("projects.thePreDeletionBackupOf"));
      await expect(page.getByRole("link", { name: tt("projects.goToBackupManagement") })).toHaveAttribute(
        "href",
        "/projects/backup",
      );
      await expect(dialog).toBeHidden();
      // Design change: the actions are in the reader, so both the list row and the reader must let the project go.
      await expect(page.getByTestId("project-row").filter({ hasText: name })).toHaveCount(0);
      await expect(row.getByRole("heading", { name })).toHaveCount(0);
      expect(existsSync(sentinel)).toBe(true);

      const backupResponse = await request.get("/api/backups");
      expect(backupResponse.ok()).toBeTruthy();
      const backupList = (await backupResponse.json()) as { backups: Array<{ fileName: string }> };
      const toast = await success.textContent();
      const backupFileName = toast?.split("：").at(-1);
      expect(backupFileName).toMatch(/^work-intelligence-e2e-\d+-pre-delete-.*\.sqlite$/);
      expect(backupList.backups.some((backup) => backup.fileName === backupFileName)).toBe(true);

      const projectsResponse = await request.get("/api/projects");
      const remainingProjects = (await projectsResponse.json()) as Array<{ id: string }>;
      expect(remainingProjects.some((remaining) => remaining.id === project.id)).toBe(false);

      await page.getByTestId("manage-deletion-audit").click();
      const deletionAudit = page.getByTestId("project-deletion-audit");
      await expect(deletionAudit).toContainText(project.id);
      await expect(deletionAudit).toContainText(tt("common.project"));
      const auditResponse = await request.get("/api/project-deletion-audits");
      expect(auditResponse.ok()).toBeTruthy();
      const auditRecords = (await auditResponse.json()) as Array<{ deletedAt: string; projectId: string }>;
      const deletedAudit = auditRecords.find((item) => item.projectId === project.id);
      if (!deletedAudit) {
        throw new Error("The project deletion audit was not returned by the API.");
      }
      await expect(deletionAudit.locator("time")).toHaveAttribute("datetime", deletedAudit.deletedAt);
      await expect(
        deletionAudit.getByText(tt("common.project"), { exact: true }).locator("..").locator("dd"),
      ).toHaveText("1");
      await expect(deletionAudit).not.toContainText(name);
      await expect(deletionAudit).not.toContainText(workspace);
      for (const width of [1440, 960, 375]) {
        await page.setViewportSize({ width, height: 900 });
        await expectNoHorizontalOverflow(page);
      }
    } finally {
      rmSync(workspace, { recursive: true, force: true });
    }
  });

  test("fills the project root from the folder dialog", async ({ page }) => {
    // Answer for the API so no real dialog opens on the machine running the tests.
    await page.route("**/api/system/pick-folder", (route) =>
      route.fulfill({ json: { outcome: "folder_picked", path: "/Users/me/code/apiary", name: "apiary" } }),
    );
    await page.goto("/projects");
    await page
      .getByRole("button", { name: tt("common.addProject") })
      .first()
      .click();
    const dialog = page.getByRole("dialog", { name: tt("common.addProject") });
    await dialog.getByRole("button", { name: tt("projects.chooseFolder") }).click();
    await expect(dialog.getByLabel(tt("projects.workspaceRoot"))).toHaveValue("/Users/me/code/apiary");
    await expect(dialog.getByLabel(tt("projects.projectName"))).toHaveValue("apiary");

    await page.unroute("**/api/system/pick-folder");
    await page.route("**/api/system/pick-folder", (route) =>
      route.fulfill({ json: { outcome: "folder_pick_unavailable", reason: "none" } }),
    );
    await dialog.getByRole("button", { name: tt("projects.chooseFolder") }).click();
    await expect(page.getByText(tt("projects.thisComputerCannotOpenA"))).toBeVisible();
    await expect(dialog.getByLabel(tt("projects.workspaceRoot"))).toHaveValue("/Users/me/code/apiary");
  });

  test("jumps to a page from the command palette", async ({ page }) => {
    await page.goto("/dashboard");
    await expect(page.getByRole("heading", { name: todayHeading }).first()).toBeVisible();
    await page.keyboard.press("Control+KeyK");
    const palette = page.getByRole("dialog", { name: tt("common.searchOrJumpToA") });
    await expect(palette).toBeVisible();
    await page.keyboard.type(tt("nav.workReports"));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(/\/reports/);
    await expect(palette).toBeHidden();
  });

  // Opt-in visual baseline: UI_SCREENSHOTS=<label> pnpm test:e2e writes docs/ui-baseline/<label>/*.png
  test("lists work that started before the report period", async ({ page, request }) => {
    const spanningFixture = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `browser-regression-spanning-${process.pid}`,
      title: "Long-running fixture work",
      summary: "Started ten days ago and finished today.",
      changedFiles: [],
      verification: { status: "passed" },
      startedAt: new Date(Date.now() - 10 * 24 * 60 * 60 * 1000).toISOString(),
    });
    await page.goto(`/reports/work?period=week&date=${reportDateOf(spanningFixture.session.completedAt)}`);
    const spanning = page.getByTestId("report-spanning");
    await expect(spanning).toContainText(tt("reports.startedEarlierCompletedInThis"));
    await expect(spanning).toContainText("Long-running fixture work");
  });

  test("shows Agent-proposed Knowledge as soon as the Agent submits it, and accepts it", async ({ page }) => {
    await page.goto("/knowledge/candidates");
    const candidates = await openCandidateRequests(page);
    await candidates.getByRole("button", { name: tt("knowledge.synthesizeCandidates") }).click();
    await expect(page.getByRole("menu")).toContainText(tt("knowledge.chooseAProjectToSynthesize"));
    await page.getByRole("menuitem", { name: "Browser Regression Fixture" }).click();
    await expect(candidates.getByTestId("knowledge-candidates-open-request")).toBeVisible();
    await expect(candidates).toContainText(tt("knowledge.candidateRequestCommand"));
    await expect(candidates.getByRole("button", { name: tt("common.copyAgentInstruction") })).toBeVisible();

    withAgentStore((store) => {
      const context = store.getKnowledgeCandidateContext({ projectRoot });
      if (context.outcome !== "knowledge_candidate_context") {
        throw new Error(`Expected candidate context, got ${context.outcome}`);
      }
      const submitted = store.submitKnowledgeCandidates({
        requestId: context.request.id!,
        candidates: [
          {
            sourceSessionId: context.sessions[0]!.id,
            kind: "gotcha",
            title: "E2E candidate: the browser suite needs its own database",
            body: "Browser tests run against an isolated SQLite file.",
            rationale: "The fixture session decided to use one isolated SQLite fixture.",
          },
        ],
      });
      expect(submitted.outcome).toBe("knowledge_candidates_submitted");
    });

    await expect(
      page.getByText(ttPattern("knowledge.theAgentSubmittedKnowledgeCandidatesForPleaseReview")),
    ).toBeVisible({ timeout: 15_000 });
    const candidate = await openCandidate(page, "E2E candidate");
    await candidate.getByRole("button", { name: tt("knowledge.accept"), exact: true }).click();
    await expect(page.getByText(tt("knowledge.addedToKnowledge"))).toBeVisible();
    await page.getByRole("tab", { name: entriesTab }).click();
    await expect(
      page.getByTestId("knowledge-row").filter({ hasText: "E2E candidate: the browser suite needs its own database" }),
    ).toBeVisible();
  });

  test("flags Knowledge whose files changed and clears the flag once confirmed", async ({ page, request }) => {
    const title = "E2E trust: fixtures live in playwright.config.ts";
    const recorded = await postJson(request, "/api/knowledge", {
      projectRoot,
      idempotencyKey: `browser-regression-trust-${process.pid}`,
      kind: "pattern",
      title,
      body: "The browser fixtures are configured in playwright.config.ts.",
      appliesTo: ["playwright.config.ts"],
    });
    expect(recorded.outcome).toBe("knowledge_recorded");
    await postJson(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `browser-regression-trust-change-${process.pid}`,
      title: "Change the browser fixtures",
      summary: "Changed playwright.config.ts after the Knowledge was recorded.",
      changedFiles: ["playwright.config.ts"],
      verification: { status: "passed" },
    });

    await page.goto("/knowledge/list");
    const row = page.getByTestId("knowledge-row").filter({ hasText: title });
    const staleMark = row.getByRole("img", { name: tt("status.possiblyStale") });
    await expect(staleMark).toBeVisible();

    // Design change: what the Agent processed is listed with what waits, on the pending tab.
    await expect(page.getByRole("tab", { name: entriesTab })).toBeInViewport();
    await page.getByRole("tab", { name: tt("knowledge.pendingTab") }).click();
    await expect(page.getByTestId("agent-knowledge-review")).toHaveCount(0);
    await page.getByRole("radio", { name: tt("knowledge.reviewFilterAgent") }).click();
    await expect(page.getByTestId("agent-knowledge-review")).toBeInViewport();
    await expect(page.getByTestId("knowledge-row")).toHaveCount(0);
    await page.getByRole("radio", { name: tt("knowledge.reviewFilterPending") }).click();
    await page.getByRole("tab", { name: entriesTab }).click();
    await row.getByRole("button").click();
    const reader = page.getByTestId("knowledge-reader");
    await reader
      .getByRole("button", { name: tt("knowledge.stillValid") })
      .first()
      .click();
    await expect(staleMark).toHaveCount(0);
    await expect(reader).not.toContainText(tt("status.possiblyStale"));
    await expect(reader.getByTestId("knowledge-trust")).toHaveAttribute(
      "title",
      ttPattern("knowledge.confirmedValidAt"),
    );
  });

  test("picks up a metadata backfill the Agent finishes while the page is open", async ({ page, request }) => {
    const finalized = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `browser-regression-backfill-${process.pid}`,
      title: "Legacy session missing verification",
      summary: "Imported before verification was recorded.",
      changedFiles: ["README.md"],
      verification: { status: "passed" },
    });
    const db = new DatabaseSync(process.env.WORK_INTELLIGENCE_E2E_DB!, { timeout: 5_000 });
    db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(finalized.session.id);
    db.close();

    await page.goto("/projects/backfill");
    await page.getByRole("button", { name: tt("projects.scanMetadataGaps") }).click();
    await expect(page.getByRole("button", { name: tt("projects.cancelBackfill") })).toBeVisible();
    await expect(page.getByText(tt("projects.pleaseProcessTheMetadataGaps"))).toBeVisible();
    await expect(page.getByRole("button", { name: tt("common.copyAgentInstruction") })).toBeVisible();

    const requests = await request.get("/api/backfill/metadata-requests");
    const pending = ((await requests.json()) as { requests: Array<{ id: string; status: string }> }).requests.find(
      (item) => item.status === "pending" || item.status === "processing",
    );
    const contextResponse = await request.get(`/api/backfill/metadata-requests/${pending?.id}/context`);
    const context = (await contextResponse.json()) as { items: Array<{ sessionId: string }> };
    expect(context.items.map((item) => item.sessionId)).toContain(finalized.session.id);
    const applied = await postJson(request, "/api/backfill/metadata", {
      requestId: pending?.id,
      updates: context.items.map((item) => ({
        sessionId: item.sessionId,
        changedFiles: ["README.md"],
        verification: { status: "passed", summary: "Confirmed from the fixture." },
      })),
    });
    expect(applied.outcome).toBe("backfill_applied");
    await expect(page.getByText(tt("projects.theAgentFinishedTheMetadata"))).toBeVisible({ timeout: 15_000 });
  });

  test("refreshes the Session list after a Session is created over REST", async ({ page, request }) => {
    let sessionListRequestCount = 0;
    let sessionListResponseCount = 0;
    page.on("request", (requestEvent) => {
      const url = new URL(requestEvent.url());
      if (requestEvent.method() === "GET" && url.pathname === "/api/sessions") {
        sessionListRequestCount += 1;
      }
    });
    page.on("response", (response) => {
      const url = new URL(response.url());
      if (response.request().method() === "GET" && url.pathname === "/api/sessions") {
        sessionListResponseCount += 1;
      }
    });

    const eventsConnected = page.waitForResponse(
      (response) => response.url().endsWith("/api/events") && response.status() === 200,
    );
    await page.goto("/sessions");
    await eventsConnected;
    await expect(page.getByTestId("session-row").first()).toBeVisible();
    await expect.poll(() => sessionListRequestCount).toBeGreaterThan(0);
    await expect.poll(() => sessionListResponseCount).toBe(sessionListRequestCount);

    async function createSession(title: string): Promise<void> {
      const finalized = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
        projectRoot,
        idempotencyKey: `browser-live-session-${process.pid}-${title}`,
        title,
        summary: "透過 REST 新增後，工作歷程應自動更新。",
        changedFiles: [],
        verification: { status: "passed" },
        completedAt: new Date().toISOString(),
      });
      expect(finalized.session.id).toBeTruthy();
    }

    const liveTitle = `即時更新前景測試 ${process.pid}`;
    const initialRequestCount = sessionListRequestCount;
    await createSession(liveTitle);
    await expect(page.getByTestId("session-row").filter({ hasText: liveTitle })).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => sessionListRequestCount).toBe(initialRequestCount + 1);
    await expect.poll(() => sessionListResponseCount).toBe(sessionListRequestCount);
    await page.waitForTimeout(200);
    expect(sessionListRequestCount).toBe(initialRequestCount + 1);

    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "hidden" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    const hiddenRequestCount = sessionListRequestCount;
    const hiddenTitle = `即時更新背景測試 ${process.pid}`;
    await createSession(hiddenTitle);
    const newRow = page.getByTestId("session-row").filter({ hasText: hiddenTitle });
    await page.waitForTimeout(2_200);
    await expect(newRow).toHaveCount(0);
    expect(sessionListRequestCount).toBe(hiddenRequestCount);

    await page.evaluate(() => {
      Object.defineProperty(document, "visibilityState", { configurable: true, value: "visible" });
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(newRow).toBeVisible({ timeout: 10_000 });
    await expect.poll(() => sessionListRequestCount).toBe(hiddenRequestCount + 1);
    await expect.poll(() => sessionListResponseCount).toBe(sessionListRequestCount);
    await page.waitForTimeout(200);
    expect(sessionListRequestCount).toBe(hiddenRequestCount + 1);
  });

  test("captures page screenshots for visual comparison", async ({ page }) => {
    const label = process.env.UI_SCREENSHOTS;
    test.skip(!label, "Set UI_SCREENSHOTS=<label> to capture screenshots.");
    test.setTimeout(120_000);
    for (const width of [1440, 960, 375]) {
      await page.setViewportSize({ width, height: 900 });
      for (const [path, heading] of pageRoutes) {
        await page.goto(path);
        await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
        await page.waitForLoadState("networkidle");
        await page.screenshot({ path: `docs/ui-baseline/${label}/${path.slice(1)}-${width}.png`, fullPage: true });
      }
    }
  });

  test("edits an Agent-proposed Knowledge candidate before accepting it", async ({ page }) => {
    const originalTitle = `E2E candidate to edit ${process.pid}`;
    const editedTitle = `E2E edited candidate ${process.pid}`;
    const editedBody = `Reviewed candidate body ${process.pid}.`;
    const candidateId = await submitKnowledgeCandidateForReview(page, {
      title: originalTitle,
      body: "Agent-proposed candidate body.",
      rationale: "Candidate fixture for reviewer edits.",
    });

    const candidates = page.getByTestId("knowledge-candidates");
    const candidate = await openCandidate(page, originalTitle);
    await candidate.getByRole("button", { name: tt("knowledge.editAndAccept"), exact: true }).click();

    const editor = page.getByRole("dialog", { name: tt("knowledge.editAndAcceptKnowledgeCandidate") });
    await expect(editor).toBeVisible();
    await editor.getByLabel(tt("knowledge.title")).fill(editedTitle);
    await editor.getByLabel(tt("common.kind"), { exact: true }).selectOption("decision");
    await editor.getByLabel(tt("common.body")).fill(editedBody);
    await editor.getByLabel(tt("knowledge.tags")).fill("E2E, reviewer-edited");
    await editor
      .getByLabel(tt("knowledge.appliesToPaths"))
      .fill("e2e/work-intelligence.spec.ts\napps/web/src/views/KnowledgeView.vue");
    await editor.getByRole("button", { name: tt("knowledge.acceptAndAddToKnowledge") }).click();

    await expect(page.getByText(tt("knowledge.addedToKnowledge"))).toBeVisible();
    await expect(candidates.getByTestId("knowledge-candidate-row").filter({ hasText: originalTitle })).toHaveCount(0);
    await page.getByRole("tab", { name: entriesTab }).click();
    const knowledge = page.getByTestId("knowledge-row").filter({ hasText: editedTitle });
    await expect(knowledge).toBeVisible();
    await expect(knowledge).toContainText(tt("status.technicalDecision"));
    await expect(knowledge).toContainText(editedBody);
    await knowledge.getByRole("button").click();
    const reader = page.getByTestId("knowledge-reader");
    await expect(reader).toContainText("E2E");
    await expect(reader).toContainText("reviewer-edited");
    await expect(reader).toContainText("e2e/work-intelligence.spec.ts");

    const accepted = withAgentStore((store) => store.listKnowledgeCandidates({ projectRoot, status: "accepted" }));
    expect(accepted.outcome).toBe("knowledge_candidates");
    if (accepted.outcome === "knowledge_candidates") {
      expect(accepted.items).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: candidateId, status: "accepted" })]),
      );
    }
  });

  test("shows the stored overlap advisory on a candidate and opens the matched Knowledge", async ({ page }) => {
    const knowledgeTitle = `Greenhouse vent latch sticks ${process.pid}`;
    const knowledgeId = withAgentStore((store) => {
      const result = store.recordKnowledge(
        {
          projectRoot,
          idempotencyKey: `e2e-overlap-${process.pid}`,
          kind: "gotcha",
          title: knowledgeTitle,
          body: "The greenhouse vent latch sticks when the frame is cold.",
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded") throw new Error(`Expected Knowledge, got ${result.outcome}`);
      return result.knowledge.id;
    });
    const title = `Greenhouse vent latch sticks when cold ${process.pid}`;
    await submitKnowledgeCandidateForReview(page, {
      title,
      body: "The greenhouse vent latch sticks when the frame is cold.",
      rationale: "Candidate fixture for the overlap advisory.",
    });

    const candidate = await openCandidate(page, title);
    const advisory = candidate.getByTestId("knowledge-candidate-overlaps");
    await expect(advisory).toBeVisible();
    await expect(advisory).toHaveAttribute("role", "note");
    await expect(advisory).toContainText(tt("knowledge.overlapAdvisory"));
    await expect(advisory).toContainText(tt("labels.overlapDuplicateKnowledge"));
    await expect(candidate.getByRole("button", { name: tt("knowledge.accept"), exact: true })).toBeEnabled();
    await advisory.getByRole("link", { name: knowledgeTitle }).click();
    await expect(page).toHaveURL(new RegExp(`knowledge=${knowledgeId}`));
  });

  test("rejects an Agent-proposed Knowledge candidate without recording it as Knowledge", async ({ page }) => {
    const title = `E2E candidate to reject ${process.pid}`;
    const candidateId = await submitKnowledgeCandidateForReview(page, {
      title,
      body: "This proposal should be rejected.",
      rationale: "Candidate fixture for the rejection flow.",
    });

    const candidates = page.getByTestId("knowledge-candidates");
    const candidate = await openCandidate(page, title);
    await candidate.getByRole("button", { name: tt("knowledge.reject"), exact: true }).click();

    const confirmation = page.getByRole("dialog", { name: tt("knowledge.rejectThisCandidate") });
    await expect(confirmation).toContainText(ttPattern("knowledge.willNotBecomeKnowledgeAnd"));
    await confirmation.getByRole("button", { name: tt("knowledge.reject"), exact: true }).click();

    await expect(page.getByText(tt("knowledge.candidateRejected"))).toBeVisible();
    await expect(candidates.getByTestId("knowledge-candidate-row").filter({ hasText: title })).toHaveCount(0);
    await page.getByRole("tab", { name: entriesTab }).click();
    await expect(page.locator("#knowledge-panel-list")).toBeVisible();
    await expect(page.getByTestId("knowledge-row").filter({ hasText: title })).toHaveCount(0);

    const rejected = withAgentStore((store) => store.listKnowledgeCandidates({ projectRoot, status: "rejected" }));
    expect(rejected.outcome).toBe("knowledge_candidates");
    if (rejected.outcome === "knowledge_candidates") {
      expect(rejected.items).toEqual(
        expect.arrayContaining([expect.objectContaining({ id: candidateId, status: "rejected" })]),
      );
    }
  });

  test("creates and displays an AI summary for an exact custom report range", async ({ page }) => {
    await page.goto(`/reports?period=custom&from=${reportDate}&to=${reportDate}`);
    const synthesis = page.getByTestId("report-synthesis");
    const createButton = synthesis.getByRole("button", { name: tt("reports.askAgentToSynthesizeThis") });
    await expect(createButton).toBeEnabled();
    const created = page.waitForResponse(
      (response) =>
        response.url().includes("/api/reports/synthesis-requests") && response.request().method() === "POST",
    );
    await createButton.click();
    await created;

    const customRequest = withAgentStore((store) => {
      const requests = store.listReportSynthesisRequests({
        period: "custom",
        from: reportDate,
        to: reportDate,
        scopeType: "all",
        status: "pending",
      });
      if (requests.outcome !== "report_synthesis_requests") {
        throw new Error(`Expected custom synthesis requests, got ${requests.outcome}`);
      }
      const request = requests.requests[0];
      if (!request) {
        throw new Error("The custom report request was not stored for the selected range.");
      }
      const context = store.getReportSynthesisContext({ requestId: request.id });
      if (context.outcome !== "report_context") {
        throw new Error(`Expected a custom report context, got ${context.outcome}`);
      }
      // The context pages its sources by cursor; the summary cites every one of them.
      const sourceSessionIds = context.sessions.map((session) => session.id);
      for (let page = context; page.completeness.state === "partial" && "nextCursor" in page.completeness;) {
        const next = store.getReportSynthesisContext({ requestId: request.id, cursor: page.completeness.nextCursor });
        if (next.outcome !== "report_context") throw new Error(`Expected a context page, got ${next.outcome}`);
        sourceSessionIds.push(...next.sessions.map((session) => session.id));
        page = next;
      }
      const saved = store.saveReportSummary({
        requestId: request.id,
        title: "自訂期間工作整理",
        executiveSummary: "自訂日期範圍已取得來源工作並完成整理。",
        highlights: [],
        risks: [],
        decisions: [],
        nextSteps: [],
        sourceSessionIds,
        generatedByAgent: "Playwright fixture",
        promptVersion: "e2e-custom-report-v1",
      });
      return { request, context, saved };
    });
    expect(customRequest.request).toMatchObject({ period: "custom", range: { from: reportDate, to: reportDate } });
    expect(customRequest.context.report).toMatchObject({
      outcome: "report",
      period: "custom",
      range: { from: reportDate, to: reportDate },
    });
    expect(customRequest.saved).toMatchObject({
      outcome: "report_summary_saved",
      summary: { period: "custom", range: { from: reportDate, to: reportDate } },
    });
    await expect(synthesis).toContainText("自訂日期範圍已取得來源工作並完成整理。", { timeout: 15_000 });
  });

  test("a report of more than 200 Sessions reads on to its last one, and its numbers count them all", async ({
    page,
    request,
  }) => {
    const longReportRoot = makeTemporaryDirectory("work-intelligence-long-report-");
    const from = "2099-01-01";
    const to = "2099-01-01";

    try {
      const project = await postJson<ProjectRecord>(request, "/api/projects", {
        name: "Long report fixture",
        rootPath: longReportRoot,
      });
      const tracked = await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
      expect(tracked.ok()).toBeTruthy();

      withAgentStore((store) => {
        for (let index = 0; index < 201; index += 1) {
          const finalized = store.finalizeSession({
            projectRoot: longReportRoot,
            idempotencyKey: `browser-report-read-on-${process.pid}-${index}`,
            title: `Long report fixture ${index}`,
            summary: "Isolated fixture for a long report.",
            completedAt: "2099-01-01T12:00:00.000Z",
            changedFiles: ["src/fixture.ts"],
            verification: { status: "failed", summary: "Synthetic failure." },
          });
          if (finalized.outcome !== "finalized") {
            throw new Error(`Expected a finalized report fixture, got ${finalized.outcome}`);
          }
        }
      });

      await page.goto(`/reports/work?period=custom&from=${from}&to=${to}&project=${project.id}`);
      const panel = page.getByRole("tabpanel");
      const shownOf = (shown: number) => tt("attention.shownOf", { shown, count: 201 });
      await expect(panel.getByTestId("work-shown")).toHaveText(shownOf(200));
      const done = panel.getByRole("list", {
        name: tt("reports.outcomesOfStatus", { status: tt("reports.groupFailed") }),
      });
      await expect(done.getByRole("listitem")).toHaveCount(200);
      await panel.getByTestId("work-more").click();
      await expect(done.getByRole("listitem")).toHaveCount(201);
      await expect(panel.getByTestId("work-shown")).toHaveText(shownOf(201));
      await expect(panel.getByTestId("work-more")).toHaveCount(0);

      await page.goto(`/reports/risks?period=custom&from=${from}&to=${to}&project=${project.id}`);
      for (const shown of [100, 200]) {
        await expect(panel.getByTestId("unverified-shown")).toHaveText(shownOf(shown));
        await panel.getByTestId("unverified-more").click();
      }
      await expect(panel.getByTestId("unverified-shown")).toHaveText(shownOf(201));
    } finally {
      rmSync(longReportRoot, { recursive: true, force: true });
    }
  });

  // This fixture creates many records and checks three viewport sizes; allow setup and assertions 60 seconds.
  test("keeps long lists and report/project tables internally scrollable at desktop, tablet, and mobile widths", async ({
    page,
    request,
  }) => {
    test.setTimeout(60_000);
    const browserErrors: string[] = [];
    page.on("console", (message) => {
      if (message.type() === "error") {
        browserErrors.push(message.text());
      }
    });
    page.on("pageerror", (error) => browserErrors.push(error.message));

    const fixtureKey = `browser-long-lists-${process.pid}-${Date.now()}`;
    const longItems = (section: string) =>
      Array.from({ length: 12 }, (_, index) => `${section} 第 ${index + 1} 筆長清單項目，供捲動檢查使用。`);
    const detail = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `${fixtureKey}-detail`,
      title: "Long list detail fixture",
      summary: "A Session with long summary, changed-file, and activity lists.",
      workSummary: {
        outcomes: longItems(tt("labels.outcomes")),
        scope: longItems(tt("labels.scope")),
        decisions: longItems(tt("common.decisions")),
        verification: longItems(tt("common.verification")),
        nextSteps: longItems(tt("common.status")),
      },
      changedFiles: Array.from({ length: 20 }, (_, index) => `src/long-list-fixture-${index + 1}.ts`),
      events: Array.from({ length: 20 }, (_, index) => ({
        type: "note",
        summary: `Long-list activity event ${index + 1}.`,
      })),
      verification: { status: "passed", summary: "Long-list fixture is valid." },
    });
    const detailSessionId = detail.session.id;

    for (let index = 1; index <= 12; index += 1) {
      const evidence = await request.post(`/api/sessions/${detailSessionId}/evidence`, {
        data: {
          kind: "test",
          reference: `${fixtureKey}-evidence-${index}`,
          summary: `長清單 Evidence 第 ${index} 筆`,
        },
      });
      expect(evidence.ok()).toBeTruthy();

      const knowledge = await postJson(request, "/api/knowledge", {
        projectRoot,
        idempotencyKey: `${fixtureKey}-knowledge-${index}`,
        kind: "pattern",
        title: `Long list Knowledge ${index}`,
        body: `Long detail Knowledge entry ${index} for virtual-list verification.`,
        sessionId: detailSessionId,
      });
      expect(knowledge.outcome).toBe("knowledge_recorded");

      const linkedSession = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
        projectRoot,
        idempotencyKey: `${fixtureKey}-linked-${index}`,
        title: `Long list linked Session ${index}`,
        summary: "A linked Session for the detail panel list.",
        changedFiles: [],
        verification: { status: "passed" },
      });
      const linked = await request.post(`/api/sessions/${detailSessionId}/links`, {
        data: { relatedSessionId: linkedSession.session.id, relation: "related" },
      });
      expect(linked.ok()).toBeTruthy();
    }

    const candidateSessions = await Promise.all(
      Array.from({ length: 12 }, (_, index) =>
        postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
          projectRoot,
          idempotencyKey: `${fixtureKey}-candidate-source-${index + 1}`,
          title: `Long list candidate source ${index + 1}`,
          summary: "An uncovered Session used for the Knowledge candidate list.",
          changedFiles: [],
          verification: { status: "passed" },
        }),
      ),
    );
    expect(candidateSessions).toHaveLength(12);
    withAgentStore((store) => {
      const requested = store.requestKnowledgeCandidates(projectRoot);
      if (requested.outcome !== "knowledge_candidate_request") {
        throw new Error(`Expected a Knowledge candidate request, got ${requested.outcome}`);
      }
      const context = store.getKnowledgeCandidateContext({ requestId: requested.request.id });
      if (context.outcome !== "knowledge_candidate_context") {
        throw new Error(`Expected Knowledge candidate context, got ${context.outcome}`);
      }
      const submitted = store.submitKnowledgeCandidates({
        requestId: requested.request.id,
        candidates: context.sessions.map((session, index) => ({
          sourceSessionId: session.id,
          kind: "gotcha",
          title: `Long list candidate ${index + 1}`,
          body: `Knowledge candidate ${index + 1} for the bounded-list check.`,
          rationale: "The fixture records a separate uncovered Session for this candidate.",
        })),
      });
      if (submitted.outcome !== "knowledge_candidates_submitted") {
        throw new Error(`Expected Knowledge candidates to submit, got ${submitted.outcome}`);
      }
      expect(submitted.candidates.length).toBeGreaterThan(5);
    });

    const metadataSessions: SessionRecord[] = [];
    for (let index = 1; index <= 12; index += 1) {
      const metadataSession = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
        projectRoot,
        idempotencyKey: `${fixtureKey}-metadata-${index}`,
        title: `Long list metadata gap ${index}`,
        summary: "A Session with deliberately missing legacy metadata.",
        changedFiles: [],
        verification: { status: "passed" },
      });
      metadataSessions.push(metadataSession.session);
    }
    const database = new DatabaseSync(process.env.WORK_INTELLIGENCE_E2E_DB!, { timeout: 5_000 });
    const clearMetadata = database.prepare(
      "UPDATE sessions SET changed_files_json = '[]', verification_json = NULL WHERE id = ?",
    );
    for (const session of metadataSessions) {
      clearMetadata.run(session.id);
    }
    database.close();

    const today = new Date(`${reportDate}T12:00:00`);
    const daysSinceMonday = (today.getDay() + 6) % 7;
    const weekStart = new Date(today);
    weekStart.setDate(weekStart.getDate() - daysSinceMonday);
    weekStart.setHours(0, 0, 0, 0);
    for (let index = 1; index <= 20; index += 1) {
      const startedAt = new Date(weekStart.getTime() - 24 * 60 * 60 * 1000).toISOString();
      await postJson(request, "/api/work/finalize", {
        projectRoot,
        idempotencyKey: `${fixtureKey}-spanning-${index}`,
        title: `Long list spanning work ${index}`,
        summary: "A Session that started before the report week and finished within it.",
        changedFiles: [],
        verification: { status: "passed" },
        startedAt,
        completedAt: new Date().toISOString(),
      });
    }

    for (let index = 1; index <= 12; index += 1) {
      const longProjectRoot = join(tmpdir(), fixtureKey, `report-project-${index}`);
      const project = await postJson<ProjectRecord>(request, "/api/projects", {
        name: `Long list report project ${index}`,
        rootPath: longProjectRoot,
      });
      const tracked = await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
      expect(tracked.ok()).toBeTruthy();

      const projectSession = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
        projectRoot: longProjectRoot,
        idempotencyKey: `${fixtureKey}-report-project-session-${index}`,
        title: `Long list project Session ${index}: ${"Long report row content ".repeat(8)}`,
        summary: "A tracked-project Session for report table scrolling.",
        changedFiles: [`src/report-project-${index}.ts`],
        verification: { status: "passed", summary: "The synthetic report fixture is valid." },
        events: [
          {
            type: "note",
            summary: `Long list decision ${index}: ${"決策範例內容".repeat(60)}`,
          },
        ],
        completedAt: new Date().toISOString(),
      });
      expect(projectSession.session.id).toBeTruthy();
    }

    for (let index = 0; index < 8; index += 1) {
      await postJson(request, "/api/backups", {});
    }

    for (const width of [1440, 960, 375]) {
      await page.setViewportSize({ width, height: 900 });
      const expectPanelFill = width >= 960;

      // On a phone the page scrolls and the list has no scroll area of its own.
      const phone = width < 640;

      await page.goto("/sessions");
      if (phone) {
        await expect(page.getByTestId("session-row").first()).toBeVisible();
        await expect(page.getByRole("list", { name: tt("sessions.workHistoryList") })).toHaveCount(0);
      } else {
        const sessionList = await expectBoundedVirtualList(page, tt("sessions.workHistoryList"));
        if (expectPanelFill) {
          await expectColumnToFillViewport(sessionList);
          await expectListToMeetPagination(sessionList);
        }
      }
      await expectListFootVisibleWithinViewport(page, "sessions");
      if (!phone) await expectUserScrollsListInternally(page, tt("sessions.workHistoryList"));
      await expectNoHorizontalOverflow(page);

      await page.goto("/knowledge/list");
      // Design change: the list is a column that scrolls on its own, with its foot pinned under it.
      await expect(page.getByTestId("knowledge-row").first()).toBeVisible();
      await expectListFootVisibleWithinViewport(page, "knowledge");
      await expectNoHorizontalOverflow(page);

      await page.goto("/knowledge/candidates");
      // Design change: the candidates are rows of the list column, which scrolls on its own inside the viewport.
      await expect(page.getByTestId("knowledge-candidate-row").first()).toBeAttached();
      const column = page.locator(".workbench__body");
      await expect(column).toHaveCSS("overflow-y", "auto");
      expect(await column.evaluate((element) => element.scrollHeight > element.clientHeight)).toBe(true);
      expect(await column.evaluate((element) => element.getBoundingClientRect().bottom <= window.innerHeight + 1)).toBe(
        true,
      );
      await expectNoHorizontalOverflow(page);

      // Design change: the project rows are plain rows in the list column, which scrolls under a fixed add button.
      await page.goto("/projects");
      const projectList = page.getByRole("list", { name: tt("projects.projectList") });
      await expect(projectList.getByTestId("project-row").first()).toBeVisible();
      // The shell drops its padding for a column page one frame after it appears.
      await expect(page.locator(".app-shell__content")).toHaveCSS("padding-top", "0px");
      const add = page.getByRole("button", { name: tt("common.addProject"), exact: true });
      const addBox = await add.boundingBox();
      const scrolled = await projectList.evaluate((element) => {
        const column = element.closest(".workbench__body")!;
        column.scrollTop = column.scrollHeight;
        return { column: column.scrollTop, page: document.querySelector("#main")!.scrollTop };
      });
      expect(scrolled.column).toBeGreaterThan(0);
      expect(scrolled.page).toBe(0);
      expect(await add.boundingBox()).toEqual(addBox);
      await expectNoHorizontalOverflow(page);

      await page.goto("/projects/import");
      // Design change: one project select and one button, not a row with its own button for every project.
      await expect(page.getByRole("button", { name: tt("projects.previewHandoffs") })).toHaveCount(1);
      await expectNoHorizontalOverflow(page);

      await page.goto("/projects/backfill");
      await page.getByRole("button", { name: tt("projects.scanMetadataGaps") }).click();
      await expect(page.getByRole("list", { name: tt("projects.metadataBackfillList") })).toBeVisible();
      await expectBoundedVirtualList(page, tt("projects.metadataBackfillList"));
      await expectNoHorizontalOverflow(page);

      // Design change: below 768px the chapters are a column of their own, left by going back.
      const openChapter = async (name: string) => {
        if (width < 768) await page.getByRole("button", { name: tt("reports.backToChapters"), exact: true }).click();
        await page.getByRole("tab", { name }).click();
      };

      // Design change: the report is one article, so its lists scroll with the reader, not inside themselves.
      await page.goto("/reports/work?period=week");
      const spanning = page.getByTestId("report-spanning");
      await expect(spanning).toContainText("Long list spanning work 1");
      await expectListScrollsWithReader(page, tt("reports.crossPeriodWorkList"));
      await expectNoHorizontalOverflow(page);

      // Design change: the projects are listed once, in the overview.
      await openChapter(tt("common.overview"));
      await expectListScrollsWithReader(page, tt("reports.reportProjectShareList"));
      await expectNoHorizontalOverflow(page);

      await openChapter(tt("labels.risks"));
      // Design change: the notes recorded with the work are a fold under the decided list; the other reminders are open.
      await page.getByTestId("report-event-notes").locator("summary").click();
      await expectListScrollsWithReader(page, tt("reports.reportRisksList"));
      await expectListScrollsWithReader(page, tt("reports.eventNotes"));
      await expectNoHorizontalOverflow(page);

      await openChapter(tt("labels.rawRecords"));
      await expectListScrollsWithReader(page, tt("reports.rawReportRecordsList"));
      await expectListFootReachable(page, "raw-records");
      await expectNoHorizontalOverflow(page);

      await openChapter(tt("labels.evidence"));
      await expectListScrollsWithReader(page, tt("reports.reportEvidenceList"));
      await expectNoHorizontalOverflow(page);

      await page.goto(`/sessions?session=${detailSessionId}`);
      const panel = sessionPanelOf(page, tt("session.sessionDetails"));
      await expect(panel).toBeVisible();
      // Design change: the summary's lists scroll with the reader, not inside themselves.
      await expectListScrollsWithReader(page, tt("session.list", { label: tt("labels.outcomes") }));
      // Design change: the changed files are closed until asked for.
      for (const [title, label] of [
        [tt("session.sectionChangedFiles"), tt("session.sessionChangedFilesList")],
        [tt("session.sectionEvidence"), tt("session.sessionEvidenceList")],
        [tt("session.linkedSessions"), tt("session.linkedSessionsList")],
        [tt("session.sectionEvents"), tt("session.sessionEventsList")],
      ] as const) {
        const summary = panel.locator("summary").filter({ hasText: title }).first();
        const disclosure = summary.locator("..");
        if ((await disclosure.getAttribute("open")) === null) {
          await summary.click();
        }
        await expectBoundedVirtualList(page, label);
      }
      await expectNoHorizontalOverflow(page);

      await page.goto("/dashboard");
      // Design change: today's finished work is part of the list column, which is what scrolls; it stays inside the page.
      // An import above left records dated after today, which fill the newest ones the overview read returns, so the
      // page says that today's list is not all of them.
      await expect(page.getByText(ttPattern("dashboard.completedTodayPartial", { count: 6 }))).toBeVisible();
      const listColumn = page.locator(".workbench__body");
      await expect(listColumn).toHaveCSS("overflow-y", "auto");
      const columnFit = await listColumn.evaluate((element) => ({
        bottom: element.getBoundingClientRect().bottom,
        mainBottom: element.closest("#main")?.getBoundingClientRect().bottom ?? window.innerHeight,
      }));
      expect(columnFit.bottom).toBeLessThanOrEqual(columnFit.mainBottom);
      await expectNoHorizontalOverflow(page);

      await page.goto("/graph");
      await expectNoHorizontalOverflow(page);

      await page.goto("/projects/backup");
      await expectBoundedVirtualList(page, tt("projects.backupList"));
      await expectNoHorizontalOverflow(page);
    }

    // Wide but not so tall that the first rows fit without internal scrolling: the compact
    // page header leaves the list most of the viewport.
    await page.setViewportSize({ width: 2048, height: 900 });
    for (const [path, heading, listName, foot] of [
      ["/sessions", tt("common.workHistory"), tt("sessions.workHistoryList"), "sessions"],
    ] as const) {
      await page.goto(path);
      const list = await expectBoundedVirtualList(page, listName);
      await expect(page.getByRole("heading", { name: heading }).first()).toBeVisible();
      await expect(page.locator("#main")).toHaveJSProperty("scrollTop", 0);
      await expectPanelToFillViewport(list);
      await expectListToMeetPagination(list);
      await expectListFootVisibleWithinViewport(page, foot);
      await expectUserScrollsListInternally(page, listName);
    }

    await page.setViewportSize({ width: 375, height: 667 });
    await page.goto("/sessions");
    await expectListFootVisibleWithinViewport(page, "sessions");
    await page.goto("/reports/raw?period=week");
    await expectListFootReachable(page, "raw-records");

    expect(browserErrors).toEqual([]);
  });
  test("edits in-progress verification and preserves report/audit distinctions @cross-browser", async ({
    page,
    request,
    browserName,
  }) => {
    test.setTimeout(90_000);
    const fixture = await postJson<{ session: SessionRecord }>(request, "/api/work/finalize", {
      projectRoot,
      idempotencyKey: `browser-progress-${process.pid}`,
      title: "Progress verification fixture",
      summary: "Synthetic completed checkpoint.",
      changedFiles: [],
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      verification: { status: "not_run" },
    });
    const id = fixture.session.id;
    for (const status of ["in_progress", "passed", "in_progress", "failed"] as const) {
      await page.goto(`/sessions?session=${id}`);
      const panel = sessionPanelOf(page, tt("session.sessionDetails"));
      await panel.getByRole("button", { name: tt("session.editSession") }).click();
      const editor = page.getByRole("dialog", { name: tt("session.editSession") });
      await editor.getByLabel(tt("session.verificationStatus")).selectOption(status);
      await editor.getByRole("button", { name: tt("common.saveChanges") }).click();
      await expect(editor).toBeHidden();
      const detail = await (await request.get(`/api/sessions/${id}`)).json();
      expect(detail.session.verification.status).toBe(status);
      expect(detail.session.id).toBe(id);
    }
    const invalid = await request.patch(`/api/sessions/${id}/verification`, { data: { status: "__proto__" } });
    expect(invalid.status()).toBe(400);
    const restored = await request.patch(`/api/sessions/${id}/verification`, {
      data: { status: "in_progress", summary: "<script>fixture</script>" },
    });
    expect(restored.ok()).toBeTruthy();
    const detail = await (await request.get(`/api/sessions/${id}`)).json();
    expect(detail.verificationHistory.map((row: { resulting: { status: string } }) => row.resulting.status)).toEqual([
      "in_progress",
      "failed",
      "in_progress",
      "passed",
      "in_progress",
    ]);
    const report = await (
      await request.get(`/api/reports?period=day&date=${reportDateOf(fixture.session.completedAt)}`)
    ).json();
    // An in-progress Session is not completed work: the report lists it under inProgress, not in totals or risks.
    expect(report.totals.verification.in_progress).toBe(0);
    expect(report.inProgress.total).toBeGreaterThan(0);
    expect(report.inProgress.sessions.some((session: { id: string }) => session.id === id)).toBeTruthy();
    expect(
      report.risks.some(
        (risk: { kind: string; newestSessionId?: string }) =>
          risk.kind === "verification" && risk.newestSessionId === id,
      ),
    ).toBeFalsy();
    for (const [width, locale] of [
      [1440, "zh-TW"],
      [960, "en-US"],
      [375, "en-US"],
      [375, "zh-TW"],
    ] as const) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((locale) => localStorage.setItem("work-intelligence:locale", locale), locale);
      await page.goto(`/sessions?session=${id}`);
      const panel = sessionPanelOf(page, textIn(locale, "session.sessionDetails"));
      await expect(panel).toContainText(textIn(locale, "common.inProgress"));
      await expect(panel).toContainText("<script>fixture</script>");
      expect(await panel.locator("script").count()).toBe(0);
      await expectNoHorizontalOverflow(page);
      // WebKit mouse clicks do not focus buttons; use keyboard activation to verify focus restoration.
      const editButton = panel.getByRole("button", { name: textIn(locale, "session.editSession") });
      await editButton.focus();
      await editButton.press("Enter");
      const editor = page.getByRole("dialog", { name: textIn(locale, "session.editSession") });
      await expect(editor.getByLabel(textIn(locale, "session.verificationStatus"))).toHaveValue("in_progress");
      await expectNoHorizontalOverflow(page);
      const axe = await new AxeBuilder({ page }).include('[role="dialog"]').withTags(["wcag2a", "wcag2aa"]).analyze();
      expect(axe.violations).toEqual([]);
      if (browserName !== "webkit")
        await page.screenshot({
          path: test.info().outputPath(`verification-progress-${width}-${locale}.png`),
        });
      await editor.press("Escape");
      await expect(editor).toBeHidden();
      await expect(panel.getByRole("button", { name: textIn(locale, "session.editSession") })).toBeFocused();
    }
  });
});

test("list pages show only the error state when their data fails to load", async ({ page }) => {
  await page.route(
    (url) => ["/api/sessions", "/api/knowledge", "/api/projects", "/api/dashboard"].includes(url.pathname),
    (route) => route.fulfill({ status: 500, json: { error: "Internal server error.", code: "internal_error" } }),
  );
  await page.goto("/sessions");
  await expect(page.getByTestId("sessions-error")).toContainText(tt("sessions.couldNotLoadWorkHistory"));
  await expect(page.getByText(tt("common.noWorkRecordsYet"))).toHaveCount(0);

  await page.goto("/knowledge/list");
  await expect(page.getByText(tt("knowledge.couldNotLoadKnowledge"))).toBeVisible();
  await expect(page.getByText(tt("knowledge.noConfirmedKnowledgeYet"))).toHaveCount(0);

  await page.goto("/projects");
  await expect(page.getByRole("main").getByText(tt("common.couldNotLoadWorkIntelligence"))).toBeVisible();
  await expect(page.getByText(tt("projects.noProjectsYet"))).toHaveCount(0);

  await page.goto("/");
  await expect(page.getByRole("main").getByText(tt("common.couldNotLoadWorkIntelligence")).first()).toBeVisible();
  await expect(page.getByText(tt("common.noWorkRecordsYet"))).toHaveCount(0);
  await expect(page.getByText(tt("dashboard.noProjectsYet"))).toHaveCount(0);
  await page.unrouteAll({ behavior: "ignoreErrors" });
});

test.describe("in English", () => {
  test.use({ locale: "en-US" });

  test("fades a segmented control's edge only while more choices lie in that direction", async ({ page }) => {
    // The period labels are fitted into a 375px phone, so the overflow needs a narrower window than that.
    await page.setViewportSize({ width: 300, height: 800 });
    await page.goto("/reports");
    const choices = page.getByRole("radiogroup", { name: textIn("en-US", "reports.chooseReportPeriod") });
    const control = page.locator(".ui-segmented").filter({ has: choices });
    await expect(control).toHaveAttribute("data-fade-end", "true");
    await expect(control).toHaveAttribute("data-fade-start", "false");

    await choices.evaluate((element) => element.scrollTo({ left: element.scrollWidth }));
    await expect(control).toHaveAttribute("data-fade-end", "false");
    await expect(control).toHaveAttribute("data-fade-start", "true");

    // The list column is 520px from a 2167px window up, wide enough for the English labels.
    await page.setViewportSize({ width: 2200, height: 900 });
    await expect(control).toHaveAttribute("data-fade-end", "false");
    await expect(control).toHaveAttribute("data-fade-start", "false");
  });
});
