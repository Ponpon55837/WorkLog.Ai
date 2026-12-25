import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Locator } from "@playwright/test";
import { AxeBuilder } from "@axe-core/playwright";
import { textIn } from "./helpers/i18n.js";

let root = "";

async function expectFitted(viewport: Locator): Promise<void> {
  await expect(viewport).toBeVisible();
  await expect
    .poll(() => viewport.evaluate((element) => element.scrollWidth - element.clientWidth))
    .toBeLessThanOrEqual(1);
  await expect.poll(() => viewport.evaluate((element) => element.scrollLeft)).toBeLessThanOrEqual(1);
}

test.beforeAll(async ({ request }) => {
  root = mkdtempSync(join(tmpdir(), "timeline-fit-fictional-"));
  const response = await request.post("/api/projects", { data: { name: "Timeline Orchard", rootPath: root } });
  expect(response.ok()).toBe(true);
  const project = await response.json();
  expect((await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } })).ok()).toBe(true);
  expect(
    (
      await request.post("/api/work/finalize", {
        data: {
          projectRoot: root,
          idempotencyKey: `timeline-${root}`,
          title: "Fictional timeline work",
          summary: "Saved fictional work",
          changedFiles: [],
          verification: { status: "passed" },
        },
      })
    ).ok(),
  ).toBe(true);
});
test.afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

for (const locale of ["zh-TW", "en-US"] as const) {
  for (const width of [1440, 960, 375]) {
    test(`automatically fits timeline on mount, range, view and resize ${locale} ${width} @cross-browser`, async ({
      page,
    }) => {
      await page.addInitScript((locale) => localStorage.setItem("work-intelligence:locale", locale), locale);
      await page.setViewportSize({ width, height: 900 });
      await page.goto("/graph/timeline?project=all");
      const timeline = page.getByTestId("graph-timeline");
      const viewport = timeline.getByRole("region", {
        name: textIn(locale, "graph.timelineChartScrollsHorizontallyThe"),
      });
      if (width === 375) {
        // A phone has no chart: the list column is the timeline there.
        await expect(timeline.getByTestId("timeline-rows").getByTestId("timeline-row").first()).toBeVisible();
        await page.setViewportSize({ width: 960, height: 900 });
      }
      await expectFitted(viewport);
      const period = timeline.getByLabel(textIn(locale, "graph.chooseTimelinePeriod"));
      await period.selectOption("365");
      await expectFitted(viewport);
      await page.setViewportSize({ width: width === 1440 ? 960 : 1440, height: 900 });
      await expectFitted(viewport);
      await timeline.getByRole("button", { name: textIn(locale, "graph.zoomTimeline"), exact: true }).click();
      await expect
        .poll(() => viewport.evaluate((element) => element.scrollWidth - element.clientWidth))
        .toBeGreaterThan(100);
      const manualWidth = await viewport.locator(".timeline__chart").getAttribute("style");
      await page.setViewportSize({ width: 1280, height: 900 });
      await expect(viewport.locator(".timeline__chart")).toHaveAttribute("style", manualWidth ?? "");
      await timeline.getByRole("radio", { name: textIn(locale, "graph.tableView"), exact: true }).click();
      await expect(timeline.getByTestId("timeline-list")).toBeVisible();
      await timeline.getByRole("radio", { name: textIn(locale, "graph.chartView"), exact: true }).click();
      await expectFitted(viewport);
      await period.selectOption("7");
      await expectFitted(viewport);
      await page.reload();
      await expectFitted(viewport);
      expect((await new AxeBuilder({ page }).include('[data-testid="graph-timeline"]').analyze()).violations).toEqual(
        [],
      );
    });
  }
}

test("stacks each day by verification, one bar a day, and reads the chosen day below @cross-browser", async ({
  page,
  request,
}) => {
  const folder = mkdtempSync(join(tmpdir(), "timeline-stack-fictional-"));
  const created = await request.post("/api/projects", { data: { name: "Timeline Stack", rootPath: folder } });
  const { id } = (await created.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBe(true);
  const made: [string, { status: string; gaps?: string[] }][] = [
    ["Clean pass", { status: "passed" }],
    ["Pass with a gap", { status: "passed", gaps: ["Not tried on a phone"] }],
    ["Second gap", { status: "passed", gaps: ["Not tried offline"] }],
    ["Broken", { status: "failed" }],
    ["Only read", { status: "not_run" }],
  ];
  for (const [title, verification] of made) {
    const response = await request.post("/api/work/finalize", {
      data: {
        projectRoot: folder,
        idempotencyKey: `timeline-stack-${folder}-${title}`,
        title,
        summary: "Saved fictional work",
        changedFiles: [],
        verification,
      },
    });
    expect(response.ok()).toBe(true);
  }

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.goto(`/graph/timeline?project=${id}`);
  const timeline = page.getByTestId("graph-timeline");
  const day = timeline.getByTestId("timeline-day");
  await expect(day).toHaveCount(1);
  for (const [key, count] of [
    ["passed", "1"],
    ["partial", "2"],
    ["failed", "1"],
    ["unverified", "1"],
  ]) {
    await expect(day.locator(`.timeline__segment--${key}`)).toHaveAttribute("data-count", count!);
  }
  await expect(day).toHaveAttribute("aria-label", new RegExp(`${textIn("zh-TW", "common.notRun")} 1`));
  await expect(day).toHaveAttribute("aria-pressed", "true");
  await expect(timeline.getByTestId("timeline-detail")).toContainText("Pass with a gap");
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
  expect((await new AxeBuilder({ page }).include('[data-testid="graph-timeline"]').analyze()).violations).toEqual([]);
  rmSync(folder, { recursive: true, force: true });
});
