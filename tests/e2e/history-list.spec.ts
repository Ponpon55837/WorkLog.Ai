import { fileURLToPath } from "node:url";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { textIn, tt } from "./helpers/i18n.js";

const fixtureRoot = fileURLToPath(new URL("../../e2e-history-list-fixture", import.meta.url));

/** A project of its own with one Session per status, each leaving one open item, finished now. */
async function seed(request: APIRequestContext, key: string, statuses: string[]) {
  const tag = `${key}-${process.pid}`;
  const projectRoot = `${fixtureRoot}/${tag}`;
  const project = await request.post("/api/projects", { data: { rootPath: projectRoot, name: `List ${tag}` } });
  const { id } = (await project.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBe(true);
  const sessionIds: string[] = [];
  for (const [index, status] of statuses.entries()) {
    const response = await request.post("/api/work/finalize", {
      data: {
        projectRoot,
        idempotencyKey: `history-list-${tag}-${index}`,
        title: `Row ${index} ${tag}`,
        summary: `Summary of row ${index}.`,
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [`Item ${index} ${tag}`] },
        changedFiles: ["src/a.ts"],
        completedAt: new Date(Date.now() - (index + 1) * 1000).toISOString(),
        verification: { status },
      },
    });
    expect(response.ok(), await response.text()).toBe(true);
    sessionIds.push(((await response.json()) as { session: { id: string } }).session.id);
  }
  return { tag, projectId: id, sessionIds };
}

test("starts every title of the list on one left edge @cross-browser", async ({ page, request }, info) => {
  const { projectId } = await seed(request, `edge-${info.project.name}`, ["passed", "failed", "not_run"]);
  await page.goto(`/sessions?project=${projectId}`);
  const titles = page.getByTestId("session-row").locator(".ui-box-row__link");
  await expect(titles).toHaveCount(3);
  const edges = await titles.evaluateAll((links) => links.map((link) => link.getBoundingClientRect().left));
  expect(new Set(edges).size).toBe(1);
  await expect(page.getByTestId("session-row").first()).not.toContainText("src/a.ts");
});

test("a day of the week strip narrows the list, and the address says so", async ({ page, request }) => {
  const { projectId } = await seed(request, "week", ["passed"]);
  await page.goto(`/sessions?project=${projectId}`);
  const today = page.getByRole("group", { name: tt("dashboard.weekDays") }).locator('[aria-current="date"]');
  const date = await today.getAttribute("data-date");
  await today.click();
  await expect(page).toHaveURL(new RegExp(`from=${date}&to=${date}`));
  await expect(today).toHaveAttribute("aria-pressed", "true");
  await expect(page.getByTestId("session-row")).toHaveCount(1);
});

test("a late answer for one open item never lands on another", async ({ page, request }) => {
  const { tag, projectId, sessionIds } = await seed(request, "late", ["passed", "passed"]);
  let release = (): void => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  const reads = new Map<string, number>();
  // Other specs write to the same server; with the change stream held, only this page decides what is read again.
  await page.route("**/api/events", () => undefined);
  await page.route(/\/api\/sessions\/[^/?]+$/, async (route) => {
    const id = new URL(route.request().url()).pathname.split("/").at(-1)!;
    reads.set(id, (reads.get(id) ?? 0) + 1);
    if (id === sessionIds[0]) await held;
    await route.continue();
  });
  await page.goto(`/sessions/outstanding?itemProject=${projectId}`);
  const reader = page.getByTestId("outstanding-reader");
  const summary = reader.getByTestId("outstanding-source-summary");
  await expect(reader.getByRole("heading", { level: 2, name: `Item 0 ${tag}` })).toBeVisible();
  await page.keyboard.press("j");
  await expect(summary).toHaveText("Summary of row 1.");

  release();
  // Nothing may change once the first read is let through, so there is no state to wait for.
  await page.waitForTimeout(1000);
  await expect(summary).toHaveText("Summary of row 1.");
  await page.keyboard.press("k");
  await expect(summary).toHaveText("Summary of row 0.");
  await expect(
    reader.getByRole("button", { name: textIn("zh-TW", "outstanding.readWholeSession", { title: `Row 0 ${tag}` }) }),
  ).toBeVisible();
  // Both are held now: going back and forth reads neither again.
  const before = [...reads.values()];
  await page.keyboard.press("j");
  await expect(summary).toHaveText("Summary of row 1.");
  await page.keyboard.press("k");
  await expect(summary).toHaveText("Summary of row 0.");
  expect([...reads.values()]).toEqual(before);
  expect(reads.get(sessionIds[1]!)).toBe(1);
});

test("rows carry no actions, and checkboxes come only when selecting is asked for", async ({ page, request }) => {
  const { tag, projectId } = await seed(request, "actions", ["passed"]);
  await page.goto(`/sessions/outstanding?itemProject=${projectId}`);
  const row = page.getByTestId("outstanding-item");
  await expect(row).toContainText(`Item 0 ${tag}`);
  // The one button of a row is the row itself; done and not needed are in the reader.
  await expect(row.getByRole("button")).toHaveCount(1);
  await expect(row.getByRole("checkbox")).toHaveCount(0);
  const select = page.getByRole("button", { name: textIn("zh-TW", "outstanding.selectItems") });
  await select.click();
  await expect(row.getByRole("checkbox")).toHaveCount(1);
  await select.click();
  await expect(row.getByRole("checkbox")).toHaveCount(0);
});

test("a phone opens an open item on a tap and comes back to the list @cross-browser", async ({
  page,
  request,
}, info) => {
  const { tag, projectId } = await seed(request, `phone-${info.project.name}`, ["passed"]);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/sessions/outstanding?itemProject=${projectId}`);
  const reader = page.getByTestId("outstanding-reader");
  await expect(page.getByTestId("outstanding-item")).toContainText(`Item 0 ${tag}`);
  await expect(reader).toHaveCount(0);
  await page.getByTestId("outstanding-item").getByRole("button").click();
  await expect(reader).toContainText(`Item 0 ${tag}`);
  await expect(reader.getByRole("button", { name: textIn("zh-TW", "outstanding.markDoneAction") })).toBeVisible();
  await reader.getByRole("button", { name: textIn("zh-TW", "session.backToList") }).click();
  await expect(reader).toHaveCount(0);
  await expect(page.getByTestId("outstanding-item")).toBeVisible();
});
