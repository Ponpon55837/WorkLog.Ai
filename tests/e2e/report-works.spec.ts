// #734: a report written by work reads as one table, one paragraph per work with its sources folded under it, and the
// rest. Screenshots for review: UI_SCREENSHOTS=<label> pnpm test:e2e report-works writes docs/ui-baseline/<label>/.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { ReportPresentation, ReportPresentationExport } from "../../packages/core/dist/index.js";
import { textIn, tt, type Locale, type MessageKey } from "./helpers/i18n.js";
import {
  REPORT_DATE,
  TITLES,
  seedSectionReport,
  seedWorkReport,
  type SeededReport,
} from "./helpers/report-works-seed.js";

const LOCALES = ["zh-TW", "en-US"] as const;
const WIDTHS = [1280, 390] as const;

const roots: string[] = [];
let works: SeededReport;
let sections: SeededReport;

function newRoot(): string {
  const root = mkdtempSync(join(tmpdir(), "wi-e2e-report-works-"));
  roots.push(root);
  return root;
}

async function openReport(page: Page, report: SeededReport, locale: Locale = "zh-TW"): Promise<Locator> {
  await page.addInitScript((value) => localStorage.setItem("work-intelligence:locale", value), locale);
  await page.goto(`/reports?period=week&date=${REPORT_DATE}&project=${report.projectId}`);
  // Below 768px the chapter list shows first.
  if (page.viewportSize()!.width < 768)
    await page.getByRole("tab", { name: textIn(locale, "common.overview") }).click();
  const box = page.getByTestId("synthesis-presentation");
  await expect(box.getByTestId("synthesis-block").first()).toBeVisible();
  return box;
}

const highlights = (box: Locator) => box.locator('[data-section="highlights"]');
const workItems = (box: Locator) => highlights(box).locator(".synthesis-block__item");

async function presentationOf(request: APIRequestContext): Promise<ReportPresentation> {
  return (await (
    await request.get(`/api/reports/summaries/${works.summaryId}/presentation`)
  ).json()) as ReportPresentation;
}

async function choose(page: Page, section: Locator, key: MessageKey, params?: Record<string, string>): Promise<void> {
  await section.getByRole("button", { name: tt("presentation.actions"), exact: true }).click();
  await page.getByRole("menuitem", { name: tt(key, params), exact: true }).click();
}

test.beforeAll(async ({ request }) => {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  works = await seedWorkReport(request, `海灣書店 ${tag}`, newRoot());
  sections = await seedSectionReport(request, `海灣書店舊 ${tag}`, newRoot());
});

test.beforeEach(async ({ request }) => {
  const { revision } = await presentationOf(request);
  await request.patch(`/api/reports/summaries/${works.summaryId}/presentation`, {
    data: { expectedRevision: revision, state: { pinned: [], hidden: [], overrides: [] } },
  });
});

test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("shows every state the backend gives, and every source once", async ({ page, request }) => {
  const { works: facts } = await presentationOf(request);
  const box = await openReport(page, works);
  const states = await workItems(box)
    .locator("[data-state]")
    .evaluateAll((all) => all.map((one) => one.getAttribute("data-state")));
  expect(states).toEqual(facts!.works.map(({ state }) => state));
  expect(new Set(states)).toEqual(new Set(["done", "in_progress", "failure_left", "open", "failed", "unknown"]));

  const cited = await workItems(box).locator(".synthesis-block__sources > div > ul > li").count();
  const others = box.getByTestId("report-others");
  const rows = others.locator("[data-source]").filter({ visible: true });
  await expect(rows).toHaveCount(10);
  await others.getByTestId("report-others-rest").locator("summary").click();
  const listed = await rows.evaluateAll((all) => all.map((one) => one.getAttribute("data-source")));
  expect(listed).toEqual(facts!.others.map(({ sessionId }) => sessionId));
  const counted = [...(await others.innerText()).matchAll(/另有 (\d+) 筆/g)].reduce(
    (sum, [, count]) => sum + Number(count),
    0,
  );
  // One cited source is voided too: it stands in its work, so the count of voided ones leaves it out.
  expect(cited + listed.length + counted).toBe(facts!.sourceCount);
  await expect(others.getByRole("heading").locator(".ui-counter")).toHaveText(String(listed.length + counted));
});

for (const locale of LOCALES) {
  test(`has the rows of the copied report's table in ${locale}`, async ({ page, request }) => {
    const { revision } = await presentationOf(request);
    const copied = (await (
      await request.get(
        `/api/reports/summaries/${works.summaryId}/presentation/export?revision=${revision}&locale=${locale}`,
      )
    ).json()) as ReportPresentationExport;
    const rows = copied.content
      .split("\n")
      .filter((line) => /^\|(?! ?-)/.test(line))
      .map((line) =>
        line
          .slice(1, -1)
          .split("|")
          .map((cell) => cell.trim()),
      );
    expect(rows).toHaveLength(9);
    const box = await openReport(page, works, locale);
    const shown = await box
      .getByTestId("report-works-top")
      .locator("tr")
      .evaluateAll((all) => all.map((row) => [...row.children].map((cell) => (cell as HTMLElement).innerText.trim())));
    expect(shown).toEqual(rows);
  });

  for (const width of WIDTHS)
    test(`fits ${width}px with everything expanded in ${locale}`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      for (const report of [works, sections]) {
        const box = await openReport(page, report, locale);
        await box
          .locator("details:not([open]) > summary")
          .evaluateAll((all) => all.forEach((summary) => (summary as HTMLElement).click()));
        const wide = await box.evaluate((element) => {
          const reader = element.closest(".workbench__reader")!;
          const right = reader.getBoundingClientRect().left + reader.clientWidth;
          return [...element.querySelectorAll("*")]
            .filter((one) => one.getBoundingClientRect().right > right + 0.5)
            .map((one) => `${one.tagName}.${one.getAttribute("class")}`);
        });
        expect(wide).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
        const axe = await new AxeBuilder({ page }).include('[data-testid="synthesis-presentation"]').analyze();
        expect(axe.violations).toEqual([]);
      }
    });
}

test("expands each work and reaches its sources with the keyboard", async ({ page, request }) => {
  const { works: facts } = await presentationOf(request);
  const box = await openReport(page, works);
  const items = workItems(box);
  await expect(items).toHaveCount(facts!.works.length);
  await highlights(box)
    .getByRole("button", { name: tt("presentation.actions"), exact: true })
    .focus();
  for (let index = 0; index < facts!.works.length; index += 1) {
    const fold = items.nth(index).locator("details");
    // The notice of a changed source has a button of its own, before the fold.
    const before = await items.nth(index).getByTestId("synthesis-block-review").getByRole("button").count();
    for (let press = 0; press <= before; press += 1) await page.keyboard.press("Tab");
    await expect(fold.locator("summary")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(fold).toHaveAttribute("open", "");
    for (const target of await fold.locator('button, [role="button"]').all()) {
      await page.keyboard.press("Tab");
      await expect(target).toBeFocused();
    }
  }
  const last = items.last().locator("details").getByRole("button").first();
  await last.focus();
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/[?&]session=/);
  await expect(
    page.locator(".ui-side-panel").getByRole("heading", { level: 2, name: TITLES.cardRecord }),
  ).toBeVisible();
});

test("shows the rest of the other work in place with the keyboard", async ({ page, request }) => {
  const { works: facts } = await presentationOf(request);
  // Any write of another test beside this one is announced here, and the page rightly reads the report again.
  await page.route("**/api/events", (route) => route.abort());
  const others = (await openReport(page, works)).getByTestId("report-others");
  const rows = others.locator("[data-source]").filter({ visible: true });
  const rest = others.getByTestId("report-others-rest");
  const address = page.url();
  await rows.nth(9).getByRole("button").focus();
  await page.keyboard.press("Tab");
  await expect(rest.locator("summary")).toBeFocused();
  const reads: string[] = [];
  page.on("request", (sent) => reads.push(sent.url()));
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(facts!.others.length);
  expect(page.url()).toBe(address);
  expect(reads.filter((url) => url.includes("/api/reports"))).toEqual([]);
  await page.keyboard.press("Tab");
  await expect(rows.nth(10).getByRole("button")).toBeFocused();
  await page.keyboard.press("Shift+Tab");
  await page.keyboard.press("Enter");
  await expect(rows).toHaveCount(10);
});

test("opens a record made after the report, and the way on from what is left", async ({ page }) => {
  const box = await openReport(page, works);
  await box.getByTestId("report-later").getByText(TITLES.mailAfter).click();
  await expect(page.locator(".ui-side-panel").getByRole("heading", { level: 2, name: TITLES.mailAfter })).toBeVisible();
  await page.keyboard.press("Escape");
  await box
    .getByTestId("report-unhandled")
    .getByRole("link", { name: tt("reports.workOpenOutstanding") })
    .click();
  await expect(page).toHaveURL(/\/sessions\/outstanding/);
  await expect(page.getByRole("tab", { selected: true })).toHaveAttribute("data-value", "outstanding");
});

test("edits, pins, hides and restores a report by work", async ({ page }) => {
  const edited = `${TITLES.mailWork}（已修好）`;
  const box = await openReport(page, works);
  await choose(page, highlights(box), "presentation.edit", { title: TITLES.mailWork });
  const dialog = page.getByRole("dialog", { name: tt("presentation.editTitle"), exact: true });
  await dialog.getByRole("textbox", { name: tt("presentation.blockTitle"), exact: true }).fill(edited);
  await dialog.getByRole("button", { name: tt("common.saveChanges"), exact: true }).click();
  await expect(dialog).toBeHidden();
  await expect(workItems(box).nth(4)).toContainText(edited);
  await expect(workItems(box).nth(4)).toContainText(tt("presentation.edited"));
  await expect(box.getByTestId("report-works-top")).toContainText(edited);

  await choose(page, box.locator('[data-section="risks"]'), "presentation.pin");
  await expect(box.getByTestId("synthesis-block").first()).toHaveAttribute("data-section", "risks");

  await choose(page, highlights(box), "presentation.hide");
  await expect(highlights(box)).toHaveCount(0);
  await expect(box.getByTestId("report-others")).toBeVisible();
  await box
    .getByRole("button", { name: tt("presentation.restore", { title: tt("reports.keyOutcomes") }), exact: true })
    .click();
  await expect(workItems(box).nth(4)).toContainText(edited);
  await choose(page, highlights(box), "presentation.restoreOriginal", { title: edited });
  await expect(workItems(box).nth(4).locator("h3")).toHaveText(TITLES.mailWork);
});

test.describe("screenshots for review", () => {
  const label = process.env.UI_SCREENSHOTS;
  test.use({ deviceScaleFactor: 2 });

  test("captures the report", async ({ page }) => {
    test.skip(!label, "Set UI_SCREENSHOTS=<label> to capture screenshots.");
    const shot = (name: string) => page.screenshot({ path: `docs/ui-baseline/${label}/report-works-${name}.png` });
    // Below the actions that stay at the top of the reading column.
    const at = async (target: Locator) =>
      target.evaluate((element: HTMLElement) => {
        element.style.scrollMarginTop = "72px";
        element.scrollIntoView({ block: "start" });
      });
    for (const locale of LOCALES)
      for (const width of WIDTHS) {
        await page.setViewportSize({ width, height: width === 1280 ? 1000 : 844 });
        const box = await openReport(page, works, locale);
        const name = (part: string) => `${part}-${width}-${locale}`;
        await at(box.getByTestId("report-works-top"));
        await shot(name("1-table"));
        await at(workItems(box).first());
        await shot(name("2-works"));
        const mail = workItems(box).nth(4);
        await mail.locator("summary").click();
        await workItems(box).nth(5).locator("summary").click();
        await at(mail);
        await shot(name("3-sources"));
        await at(box.getByTestId("report-others"));
        await shot(name("4-others"));
        const rest = box.getByTestId("report-others-rest");
        await at(rest);
        await shot(name("4-others-folded"));
        await rest.locator("summary").click();
        await at(rest);
        await shot(name("4-others-open"));
        await box.getByTestId("report-works-basis").scrollIntoViewIfNeeded();
        await shot(name("5-left"));
        await openReport(page, sections, locale);
        await shot(name("6-old-report"));
      }
  });
});
