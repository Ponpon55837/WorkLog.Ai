// The trend chapter's last eight periods, the bars that open their period, and what the risks and work chapters say.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

const made: { root: string; projectId: string }[] = [];

async function project(request: APIRequestContext): Promise<{ root: string; projectId: string }> {
  const root = mkdtempSync(join(tmpdir(), "wi-e2e-trend-"));
  const created = (await (
    await request.post("/api/projects", { data: { name: `Fictional trend ${root.slice(-6)}`, rootPath: root } })
  ).json()) as { id: string };
  await request.patch(`/api/projects/${created.id}`, { data: { status: "tracked" } });
  made.push({ root, projectId: created.id });
  return { root, projectId: created.id };
}

async function finalize(
  request: APIRequestContext,
  root: string,
  title: string,
  date: string,
  verification: Record<string, unknown> = { status: "passed" },
  decisions: { text: string; origin: string }[] = [],
): Promise<void> {
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `${title}-${root}`,
      title,
      summary: "Fictional completed work.",
      completedAt: `${date}T12:00:00Z`,
      changedFiles: ["src/fiction.ts"],
      verification,
      workSummary: { outcomes: [`Done ${title}`], scope: [], decisions, verification: [], nextSteps: [] },
    },
  });
  expect(saved.ok()).toBeTruthy();
}

test.afterAll(async ({ request }) => {
  for (const { root, projectId } of made) {
    await request.patch(`/api/projects/${projectId}`, { data: { status: "ignored" } });
    rmSync(root, { recursive: true, force: true });
  }
});

test("the last eight periods are stacked by result and a column opens its period @cross-browser", async ({
  page,
  request,
}) => {
  const { root, projectId } = await project(request);
  await finalize(request, root, "This week passed", "2026-09-08");
  await finalize(request, root, "This week failed", "2026-09-09", { status: "failed" });
  await finalize(request, root, "Last week", "2026-09-02");

  await page.goto(`/reports/trend?period=week&date=2026-09-10&project=${projectId}`);
  const columns = page.getByRole("group", { name: tt("reports.lastEightPeriods") }).getByRole("button");
  await expect(columns).toHaveCount(8);
  await expect(columns.last()).toHaveAttribute("aria-current", "true");
  await expect(columns.last()).toHaveAccessibleName(/2 筆，1 筆失敗/);
  await expect(columns.last().locator(".verify-mark--failed")).toHaveCount(1);
  await expect(columns.nth(6)).toHaveAccessibleName(/1 筆/);
  // A period without work is an empty column, not an unread one.
  await expect(columns.first()).toHaveAccessibleName(/0 筆/);

  await columns.nth(6).focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/reports\/trend\?.*date=2026-08-31/);
  await expect(columns.last()).toHaveAccessibleName(/1 筆/);
});

test("periods whose request failed say so instead of showing nothing done @cross-browser", async ({
  page,
  request,
}) => {
  const { projectId } = await project(request);
  await page.route("**/api/insights/timeline**", (route) => route.abort());

  await page.goto(`/reports/trend?period=week&date=2026-09-10&project=${projectId}`);
  const columns = page.getByRole("group", { name: tt("reports.lastEightPeriods") }).getByRole("button");
  await expect(columns).toHaveCount(8);
  for (const column of await columns.all()) {
    await expect(column).toContainText(tt("reports.periodUnread"));
    await expect(column).not.toHaveAccessibleName(/筆/);
  }
});

test("the overview stacks each day, folds the other numbers and lists each project on a line @cross-browser", async ({
  page,
  request,
}) => {
  const { root, projectId } = await project(request);
  await finalize(request, root, "Checked", "2026-09-09");
  await finalize(request, root, "Broken", "2026-09-09", { status: "failed" });
  await finalize(request, root, "Unrun", "2026-09-09", { status: "not_run" });

  await page.goto(`/reports?period=week&date=2026-09-10&project=${projectId}`);
  const chart = page.getByRole("group", { name: tt("reports.reportPeriodDistributionList") });
  await expect(chart.getByRole("button")).toHaveCount(7);
  const wednesday = chart.getByRole("button", { name: /9 月 9 日/ });
  for (const kind of ["passed", "failed", "none"]) {
    await expect(wednesday.locator(`.verify-mark--${kind}`)).toHaveCount(1);
  }
  const breakdown = page.getByTestId("report-breakdown");
  await breakdown.getByText(tt("reports.asTable")).click();
  const row = breakdown.getByRole("row", { name: /9 月 9 日/ });
  await expect(row.getByRole("cell")).toHaveText(["3", "3", "1", "0", "1", "1"]);
  await expect(page.getByRole("img", { name: new RegExp(`${tt("reports.notChecked")} 1`) })).toBeVisible();

  const events = page.getByTestId("report-stat-events");
  await expect(events).toBeHidden();
  await page.getByText(tt("reports.moreNumbers")).click();
  await expect(events).toBeVisible();

  const projects = breakdown.getByRole("list", { name: tt("reports.reportProjectShareList") });
  await expect(projects.getByRole("listitem")).toContainText(tt("reports.piecesCount", { count: 3 }));
});

test("a column of the period's distribution opens that day @cross-browser", async ({ page, request }) => {
  const { root, projectId } = await project(request);
  await finalize(request, root, "Only work", "2026-09-09");

  await page.goto(`/reports?period=week&date=2026-09-10&project=${projectId}`);
  const chart = page.getByRole("group", { name: tt("reports.reportPeriodDistributionList") });
  await chart.getByRole("button", { name: /9 月 9 日/ }).click();
  await expect(page).toHaveURL(/period=day/);
  await expect(page).toHaveURL(/date=2026-09-09/);
});

test("the year of activity reads without axis labels, from the left edge @cross-browser", async ({ page, request }) => {
  const { root, projectId } = await project(request);
  await finalize(request, root, "Only work", "2026-09-09");

  await page.goto(`/reports/trend?period=week&date=2026-09-10&project=${projectId}`);
  const calendar = page.getByRole("group", { name: tt("dashboard.activityCalendarLabel") });
  await expect(calendar).toBeVisible();
  const heatmap = calendar.locator("xpath=..");
  await expect(heatmap).toHaveText("");
  // The project menu is words alone.
  await expect(page.locator(".ui-select__icon")).toHaveCount(0);
  const left = (element: Element) => Math.round(element.getBoundingClientRect().left);
  expect(await calendar.evaluate(left)).toBe(await page.getByTestId("activity-total").evaluate(left));
});

test("a list past its first page reads on to its last row, and the risks say what is missing @cross-browser", async ({
  page,
  request,
}) => {
  test.setTimeout(120_000);
  const { root, projectId } = await project(request);
  await finalize(request, root, "Told why", "2026-09-08", { status: "failed", summary: "Two merges collide." }, [
    { text: "Keep both quantities.", origin: "user_requested" },
  ]);
  for (let index = 0; index < 100; index += 1) {
    await finalize(request, root, `Quiet failure ${index}`, "2026-09-09", { status: "failed" });
  }

  await page.goto(`/reports/risks?period=week&date=2026-09-10&project=${projectId}`);
  const panel = page.getByRole("tabpanel");
  const unverified = panel.getByRole("list", { name: tt("reports.notFullyVerified") }).getByRole("listitem");
  const shown = panel.getByTestId("unverified-shown");
  const more = panel.getByTestId("unverified-more");
  await expect(shown).toHaveText(tt("attention.shownOf", { shown: 100, count: 101 }));
  await expect(unverified).toHaveCount(100);
  await more.click();
  await expect(unverified).toHaveCount(101);
  await expect(shown).toHaveText(tt("attention.shownOf", { shown: 101, count: 101 }));
  await expect(more).toHaveCount(0);
  await expect(unverified.filter({ hasText: "Told why" })).toContainText("Two merges collide.");
  await expect(unverified.filter({ hasText: "Quiet failure 0" })).toContainText(tt("reports.failedWithoutReason"));
  const decided = panel.getByRole("list", { name: tt("reports.decidedList") });
  await expect(decided).toContainText("Keep both quantities.");
  await expect(decided).toContainText(tt("reports.originUser"));

  await page.goto(`/reports/work?period=week&date=2026-09-10&project=${projectId}`);
  const rows = panel.getByRole("list", { name: tt("reports.outcomesOfStatus", { status: tt("reports.groupFailed") }) });
  await expect(rows.getByRole("listitem")).toHaveCount(101);
});
