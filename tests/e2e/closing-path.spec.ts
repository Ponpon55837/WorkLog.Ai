// Who closed an open item: on its row, in its reading panel and at the next step it came from.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

const STEPS = ["日光節約切換日尚未測試", "匯出檔的日期欄位要一起改", "舊報表補上時區說明"] as const;
/** The later Session whose verification failed. */
const FAILED_WORK = "匯出日期欄位改用 UTC";

async function finalize(request: APIRequestContext, data: Record<string, unknown>): Promise<string> {
  const saved = await request.post("/api/work/finalize", {
    data: { summary: "虛構示範。", changedFiles: ["src/a.ts"], ...data },
  });
  expect(saved.ok(), await saved.text()).toBeTruthy();
  return ((await saved.json()) as { session: { id: string } }).session.id;
}

/** A Session with three next steps: one closed by a later Session that passed, one by a later one that failed. */
async function seed(request: APIRequestContext) {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const projectRoot = mkdtempSync(join(tmpdir(), "closing-fictional-"));
  roots.push(projectRoot);
  const created = await request.post("/api/projects", { data: { name: `Reports ${tag}`, rootPath: projectRoot } });
  const { id: projectId } = (await created.json()) as { id: string };
  await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } });
  const source = await finalize(request, {
    projectRoot,
    idempotencyKey: `${tag}-source`,
    title: "報表日期改用 UTC 換算",
    completedAt: "2026-12-10T03:00:00.000Z",
    verification: { status: "passed" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [...STEPS] },
  });
  const listed = await request.get(`/api/outstanding-items?projectId=${projectId}`);
  const { items } = (await listed.json()) as { items: { id: string; text: string }[] };
  const itemOf = (text: string) => items.find((item) => item.text === text)!.id;
  await finalize(request, {
    projectRoot,
    idempotencyKey: `${tag}-passed`,
    title: "補測日光節約切換日",
    completedAt: "2026-12-14T03:00:00.000Z",
    verification: { status: "passed" },
    resolvedOutstandingItemIds: [itemOf(STEPS[0])],
  });
  const failed = await finalize(request, {
    projectRoot,
    idempotencyKey: `${tag}-failed`,
    title: FAILED_WORK,
    completedAt: "2026-12-15T03:00:00.000Z",
    verification: { status: "failed" },
    resolvedOutstandingItemIds: [itemOf(STEPS[1])],
  });
  return { projectId, source, failed };
}

async function tabTo(page: Page, name: string): Promise<void> {
  const focused = () => page.evaluate(() => document.activeElement?.textContent?.trim() ?? "");
  await expect
    .poll(async () => {
      if ((await focused()) !== name) await page.keyboard.press("Tab");
      return focused();
    })
    .toBe(name);
}

for (const width of [1440, 390]) {
  test(`${width}px: a closed item says who closed it and opens that work by keyboard @cross-browser`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const { projectId, failed } = await seed(request);

    await page.goto(`/sessions/outstanding?itemProject=${projectId}&itemStatus=completed`);
    const row = (text: string) => page.getByTestId("outstanding-item").filter({ hasText: text });
    await expect(row(STEPS[0]).getByTestId("outstanding-item-closed-by")).toHaveText(
      tt("outstanding.closedByLaterSession"),
    );
    await expect(row(STEPS[1]).getByTestId("outstanding-item-closed-by")).toHaveText(tt("outstanding.closedByFailed"));

    await row(STEPS[1]).click();
    const reader = page.getByTestId("outstanding-reader");
    await expect(reader.getByTestId("outstanding-closing")).toContainText(tt("outstanding.closerFailed"));
    await tabTo(page, tt("outstanding.readWholeSession", { title: FAILED_WORK }));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`session=${failed}`));
  });

  test(`${width}px: a next step links the work that closed it, by keyboard @cross-browser`, async ({
    page,
    request,
  }) => {
    await page.setViewportSize({ width, height: 900 });
    const { projectId, source, failed } = await seed(request);

    await page.goto(`/sessions?project=${projectId}&session=${source}`);
    const summary = page.getByTestId("session-work-summary");
    await expect(summary).toContainText(tt("outstanding.closerFailed"));
    await tabTo(page, tt("outstanding.closedBySession", { title: FAILED_WORK }));
    await page.keyboard.press("Enter");
    await expect(page).toHaveURL(new RegExp(`session=${failed}`));
    await expect(page.getByRole("heading", { name: FAILED_WORK })).toBeVisible();
  });
}
