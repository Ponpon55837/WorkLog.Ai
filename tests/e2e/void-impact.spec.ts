import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

/** A tracked project with one finished Session. */
async function citedSession(request: APIRequestContext): Promise<{ projectId: string; sessionId: string }> {
  const root = mkdtempSync(join(tmpdir(), "wi-e2e-void-impact-"));
  roots.push(root);
  const project = (await (
    await request.post("/api/projects", { data: { name: "Fictional void preview", rootPath: root } })
  ).json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const { session } = (await (
    await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `void-impact-${root}`,
        title: "Fictional cited work",
        summary: "Fictional completed work.",
        completedAt: "2026-09-10T12:00:00Z",
        changedFiles: [],
        verification: { status: "passed" },
      },
    })
  ).json()) as { session: { id: string } };
  return { projectId: project.id, sessionId: session.id };
}

/** A report of the week of 2026-09-10 that cites the Session, in the group of the given time zone. */
async function citingReport(
  request: APIRequestContext,
  { projectId, sessionId }: { projectId: string; sessionId: string },
  title: string,
  timeZone?: string,
): Promise<string> {
  const { request: synthesis } = (await (
    await request.post("/api/reports/synthesis-requests", {
      data: { period: "week", date: "2026-09-10", projectId, ...(timeZone ? { timeZone } : {}) },
    })
  ).json()) as { request: { id: string } };
  await request.get(`/api/reports/synthesis-requests/${synthesis.id}/context`);
  const saved = await request.post("/api/reports/summaries", {
    data: {
      requestId: synthesis.id,
      title,
      executiveSummary: `${title} text.`,
      themes: [{ title: "Theme", detail: "Detail.", sourceSessionIds: [sessionId] }],
      highlights: [],
      verification: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [sessionId],
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    },
  });
  expect(saved.ok()).toBeTruthy();
  return ((await saved.json()) as { summary: { id: string } }).summary.id;
}

async function openImpactList(page: Page, sessionId: string) {
  await page.goto(`/sessions?session=${sessionId}`);
  await page.getByRole("button", { name: textIn("zh-TW", "session.moreActions") }).click();
  await page.getByRole("menuitem", { name: textIn("zh-TW", "session.voidSession") }).click();
  const impact = page.getByTestId("void-impact");
  await impact.getByText(textIn("zh-TW", "session.voidImpactShowList")).click();
  return impact;
}

// A change event makes an open dialog read its list again, which closes the list under the click: other specs write
// while these run, so the two tests below hold the events back.
test.beforeEach(async ({ page }) => {
  await page.route("**/api/events", () => undefined);
});

test("the void dialog lists what cites the Session and cancelling leaves it as it was", async ({ page, request }) => {
  const cited = await citedSession(request);
  await citingReport(request, cited, "Fictional citing report");

  await page.goto(`/sessions?session=${cited.sessionId}`);
  await page.getByRole("button", { name: textIn("zh-TW", "session.moreActions") }).click();
  await page.getByRole("menuitem", { name: textIn("zh-TW", "session.voidSession") }).click();
  const dialog = page.getByRole("dialog", { name: textIn("zh-TW", "session.voidSession") });
  const impact = dialog.getByTestId("void-impact");
  await impact.getByText(textIn("zh-TW", "session.voidImpactShowList")).click();
  await expect(impact.getByRole("link", { name: "Fictional citing report" })).toBeVisible();
  await dialog.getByRole("button", { name: textIn("zh-TW", "common.cancel") }).click();
  await expect(dialog).toBeHidden();
  const detail = (await (await request.get(`/api/sessions/${cited.sessionId}`)).json()) as {
    session: { voided?: { at: string } };
  };
  expect(detail.session.voided).toBeUndefined();

  await page.getByRole("button", { name: textIn("zh-TW", "session.moreActions") }).click();
  await page.getByRole("menuitem", { name: textIn("zh-TW", "session.voidSession") }).click();
  await impact.getByText(textIn("zh-TW", "session.voidImpactShowList")).click();
  await impact.getByRole("link", { name: "Fictional citing report" }).click();
  await expect(page).toHaveURL(/\/reports\/overview\?period=week&date=\d{4}-\d{2}-\d{2}&project=[^&]+&report=/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("a report link opens that report or says why it cannot @cross-browser", async ({ page, request }) => {
  const cited = await citedSession(request);
  const taipei = {
    title: "Fictional Taipei report",
    id: await citingReport(request, cited, "Fictional Taipei report", "Asia/Taipei"),
  };
  const newYork = {
    title: "Fictional New York report",
    id: await citingReport(request, cited, "Fictional New York report", "America/New_York"),
  };
  const heading = page.locator("[data-report-title]");

  for (const report of [taipei, newYork]) {
    const impact = await openImpactList(page, cited.sessionId);
    const read = page.waitForResponse((response) =>
      response.url().endsWith(`/api/reports/summaries/${report.id}/presentation`),
    );
    await impact.getByRole("link", { name: report.title }).click();
    expect((await read).ok()).toBeTruthy();
    await expect(page).toHaveURL(new RegExp(`/reports/overview\\?.*report=${report.id}`));
    await expect(heading).toHaveText(report.title);
    await expect(page.getByText(`${report.title} text.`)).toBeVisible();
    await page.reload();
    await expect(heading).toHaveText(report.title);
  }

  // Another period is another report: the address drops the one the link named.
  await page.getByRole("button", { name: textIn("zh-TW", "reports.previousPeriod") }).click();
  await expect(page).not.toHaveURL(/report=/);

  for (const removed of [taipei, newYork]) {
    const kept = removed === taipei ? newYork : taipei;
    // The dialog keeps the list it read, as it does when the report goes while it is open.
    let listed: string | undefined;
    await page.route("**/void-impact", async (route) => {
      listed ??= await (await route.fetch()).text();
      await route.fulfill({ contentType: "application/json", body: listed });
    });
    const impact = await openImpactList(page, cited.sessionId);
    await expect(impact.getByRole("link", { name: removed.title })).toBeVisible();
    expect((await request.delete(`/api/reports/summaries/${removed.id}`)).ok()).toBeTruthy();
    // A narrow screen shows the report too, not the list of chapters.
    await page.setViewportSize({ width: 390, height: 844 });
    await impact.getByRole("link", { name: removed.title }).click();
    const notice = page.getByTestId("report-link-unavailable");
    await expect(notice).toContainText(textIn("zh-TW", "reports.linkedReportUnavailable"));
    await expect(page.getByText(kept.title)).toHaveCount(0);
    await expect(page.getByTestId("synthesis-presentation")).toHaveCount(0);
    await notice.getByRole("button", { name: textIn("zh-TW", "reports.showCurrentVersion") }).click();
    await expect(notice).toHaveCount(0);
    await expect(page).not.toHaveURL(/report=/);
    await page.unroute("**/void-impact");
    await page.setViewportSize({ width: 1280, height: 720 });
    // Put it back for the next round.
    removed.id = await citingReport(
      request,
      cited,
      removed.title,
      removed === taipei ? "Asia/Taipei" : "America/New_York",
    );
  }
});
