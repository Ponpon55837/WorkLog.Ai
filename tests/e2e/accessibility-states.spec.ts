import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import { navMenu } from "./helpers/nav.js";
import { filterSelect } from "./helpers/filter-select.js";
import { textIn, type Locale, type MessageKey } from "./helpers/i18n.js";

// Unique per module load: a failed test restarts the worker and re-runs beforeAll against the same server, so fixed names would be seeded twice.
const runId = randomUUID().slice(0, 8);
const projectName = `Accessibility States Orchard ${runId}`;
const sessionTitle = `Accessibility states fictional pruning work ${runId}`;
const knowledgeTitle = `Accessibility states fictional rule ${runId}`;
const locales: readonly Locale[] = ["zh-TW", "en-US"];
// Design change: the first page is headed by today's date ("今天，…"), not "工作總覽".
const pages: ReadonlyArray<readonly [string, MessageKey]> = [
  ["/dashboard", "dashboard.todayHeading"],
  ["/sessions", "common.workHistory"],
  ["/knowledge", "nav.knowledge"],
  ["/reports", "nav.reports"],
  ["/graph", "nav.workGraph"],
  ["/projects", "common.project"],
  // Design change: the status page is titled with its conclusion; its first section names the page's content.
  ["/system-status", "manage.currentState"],
];

let root = "";
let sessionId = "";

// `scope` limits the scan to the component a state test is about; whole pages are scanned by the page tests.
async function seriousViolations(page: Page, label: string, scope?: string): Promise<string[]> {
  const axe = new AxeBuilder({ page });
  const { violations } = await (scope ? axe.include(scope) : axe).analyze();
  const failures: string[] = [];
  for (const violation of violations) {
    if (violation.impact !== "critical" && violation.impact !== "serious") continue;

    const selectors = violation.nodes.map((node) => node.target.join(" ")).join("; ");
    failures.push(`${label}: ${violation.id} — ${violation.help}${selectors ? ` (${selectors})` : ""}`);
  }
  return failures;
}

async function expectNoSeriousViolations(page: Page, label: string, scope?: string): Promise<void> {
  const failures = await seriousViolations(page, label, scope);
  expect(failures, `axe found critical or serious accessibility issues:\n${failures.join("\n")}`).toEqual([]);
}

async function useLocale(page: Page, locale: Locale): Promise<void> {
  await page.addInitScript((value) => window.localStorage.setItem("work-intelligence:locale", value), locale);
}

test.beforeAll(async ({ request }) => {
  root = mkdtempSync(join(tmpdir(), "a11y-states-fictional-"));
  const project = await request.post("/api/projects", { data: { name: projectName, rootPath: root } });
  expect(project.ok()).toBeTruthy();
  const projectId = ((await project.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();

  const knowledge = await request.post("/api/knowledge", {
    data: {
      projectRoot: root,
      idempotencyKey: `a11y-states-knowledge-${root}`,
      kind: "gotcha",
      title: knowledgeTitle,
      body: "Prune the fictional orchard before the first frost.",
      appliesTo: ["src/orchard.ts"],
    },
  });
  expect(knowledge.ok()).toBeTruthy();

  for (const [index, title] of [sessionTitle, `Accessibility states fictional irrigation work ${runId}`].entries()) {
    const finalized = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `a11y-states-session-${root}-${index}`,
        title,
        summary: "Fictional evidence for the accessibility state scans.",
        changedFiles: ["src/orchard.ts", "src/irrigation/schedule.ts", "docs/orchard-notes.md"],
        verification: { status: "passed", summary: "Fictional checks passed." },
        workSummary: {
          outcomes: ["The fictional orchard is pruned."],
          scope: ["Orchard scheduling."],
          decisions: ["Keep the schedule in one module."],
          verification: ["Fictional checks passed."],
          nextSteps: ["Plan the next fictional harvest."],
        },
      },
    });
    expect(finalized.ok()).toBeTruthy();
    if (index === 0) sessionId = ((await finalized.json()) as { session: { id: string } }).session.id;
  }
});

test.afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test("has no critical or serious axe violations on primary pages in English @accessibility", async ({ page }) => {
  test.setTimeout(90_000);
  await useLocale(page, "en-US");
  const failures: string[] = [];

  for (const [path, heading] of pages) {
    await page.goto(path);
    // The heading's date is filled in, so only the words before it are matched there.
    const name = textIn("en-US", heading).split("{date}")[0]!;
    await expect(page.getByRole("heading", { name }).first()).toBeVisible();
    failures.push(...(await seriousViolations(page, `en-US ${path}`)));
  }

  expect(failures, `axe found critical or serious accessibility issues:\n${failures.join("\n")}`).toEqual([]);
});

test("searches Sessions from a palette that mounts already open", async ({ page }) => {
  // Hold the lazily loaded overlays chunk so the palette is opened before its component exists.
  let releaseOverlays: () => void = () => undefined;
  const overlaysHeld = new Promise<void>((resolve) => (releaseOverlays = resolve));
  await page.route("**/assets/AppOverlays-*.js", async (route) => {
    await overlaysHeld;
    await route.continue();
  });
  await page.goto("/dashboard");
  await expect(page.locator(".workbench__find")).toBeVisible();
  await page.getByRole("button", { name: textIn("zh-TW", "layout.searchSessionsKnowledgeOrJump") }).click();
  releaseOverlays();
  const palette = page.getByRole("dialog", { name: textIn("zh-TW", "common.searchOrJumpToA") });
  const search = page.waitForRequest((request) => new URL(request.url()).pathname === "/api/sessions");
  await palette.getByRole("combobox").fill(sessionTitle);
  await search;
  await expect(palette.getByRole("option", { name: sessionTitle })).toBeVisible();
});

for (const locale of locales) {
  test.describe(`interactive states in ${locale}`, () => {
    test.beforeEach(async ({ page }) => {
      await useLocale(page, locale);
    });

    test(`has no critical or serious axe violations in the command palette ${locale} @accessibility`, async ({
      page,
    }) => {
      // The palette and its backdrop are all it adds to the page. The Dashboard behind it (a year of heatmap
      // buttons, about 20 times the palette's nodes) is scanned by the page tests; scanning it in every palette
      // state made this test four whole-page scans long.
      const paletteScope = ".palette__backdrop";
      await page.goto("/dashboard");
      await expect(page.locator(".workbench__find")).toBeVisible();
      const searchName = textIn(locale, "layout.searchSessionsKnowledgeOrJump");
      await page.getByRole("button", { name: searchName }).click();
      // Scoped to the palette dialog: the Sessions "per page" select is a combobox too.
      const palette = page.getByRole("dialog", { name: textIn(locale, "common.searchOrJumpToA") });
      const input = palette.getByRole("combobox");
      await expect(input).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} palette open`, paletteScope);

      await input.fill("Accessibility states");
      await expect(palette.getByRole("option").first()).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} palette with results`, paletteScope);

      await input.fill(`no fictional match ${runId}`);
      await expect(palette.getByRole("status")).toHaveText(textIn(locale, "palette.noMatchingItems"));
      await expectNoSeriousViolations(page, `${locale} palette without results`, paletteScope);

      await page.keyboard.press("Escape");
      await expect(input).toBeHidden();
      await page.keyboard.press("ControlOrMeta+k");
      await expect(input).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} palette opened by keyboard`, paletteScope);
    });

    test(`has no critical or serious axe violations in the Session side panel ${locale} @accessibility`, async ({
      page,
    }) => {
      await page.goto(`/sessions?session=${sessionId}`);
      // Beside the list on a wide screen, the panel is a region rather than a dialog.
      const panel = page.getByRole("region", { name: textIn(locale, "session.sessionDetails") });
      await expect(panel).toBeVisible();
      await expect(panel.getByText(sessionTitle).first()).toBeVisible();
      // The files are folded with their count; opened, so that the check covers the list too.
      await panel
        .locator("summary")
        .filter({ hasText: textIn(locale, "session.sectionChangedFiles") })
        .click();
      await expect(panel.getByText("src/irrigation/schedule.ts").first()).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} Session side panel`);
    });

    test(`has no critical or serious axe violations in the Session editor dialog ${locale} @accessibility`, async ({
      page,
    }) => {
      await page.goto(`/sessions?session=${sessionId}`);
      await page.getByRole("button", { name: textIn(locale, "session.editSession") }).click();
      const close = page.getByRole("button", { name: textIn(locale, "ui.closeDialog") });
      await expect(close).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} Session editor dialog`);
      await close.click();
      await expect(close).toBeHidden();
    });

    test(`has no critical or serious axe violations in the Knowledge editor dialog ${locale} @accessibility`, async ({
      page,
    }) => {
      // The list has pages, and other specs add Knowledge to the same database.
      await page.goto(`/knowledge/list?q=${encodeURIComponent(knowledgeTitle)}`);
      const row = page.getByTestId("knowledge-row").filter({ hasText: knowledgeTitle }).first();
      await expect(row).toBeVisible();
      // Design change: a row opens the record beside the list, and editing is a button of its toolbar.
      await row.getByRole("button").click();
      await page
        .getByTestId("knowledge-reader")
        .getByRole("button", { name: textIn(locale, "knowledge.edit") })
        .click();
      const dialog = page.getByRole("dialog", { name: textIn(locale, "knowledge.editKnowledge") });
      await expect(dialog).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} Knowledge editor dialog`);
      await dialog.getByRole("button", { name: textIn(locale, "ui.closeDialog") }).click();
      await expect(dialog).toBeHidden();
    });

    test(`has no critical or serious axe violations in the delete-project dialog ${locale} @accessibility`, async ({
      page,
    }) => {
      await page.goto("/projects");
      // Design change: a project's actions are in the reader, so the project is chosen from the list first.
      await page
        .getByRole("list", { name: textIn(locale, "projects.projectList") })
        .getByRole("button", { name: projectName, exact: true })
        .click();
      const trigger = page.getByRole("button", {
        name: textIn(locale, "projects.permanentlyDelete", { name: projectName }),
        exact: true,
      });
      await trigger.click();
      const dialog = page.getByRole("dialog", { name: textIn(locale, "projects.permanentlyDeleteProjectData") });
      await expect(dialog).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} delete-project dialog`);
      await dialog.getByRole("button", { name: textIn(locale, "common.cancel") }).click();
      await expect(dialog).toBeHidden();
    });

    test(`has no critical or serious axe violations in open menus ${locale} @accessibility`, async ({ page }) => {
      // An open menu adds its panel (teleported to <body>) and flips its trigger to aria-expanded; the page behind it
      // is scanned by the page tests.
      const actionMenuScope = '.ui-action-menu__panel, .ui-action-menu__trigger[aria-expanded="true"]';
      const dateMenuScope = '.ui-date-range__panel, .ui-date-range__trigger[aria-expanded="true"]';
      await page.goto("/dashboard");
      // The language menu left with the top bar; the Manage menu of the navigation is the one every page has.
      await navMenu(page, locale, "nav.manage").click();
      await expect(page.getByRole("menuitem").first()).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} manage menu`, actionMenuScope);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menuitem").first()).toBeHidden();

      await page.goto("/sessions");
      const filters = page.getByRole("main");
      const projectFilter = filterSelect(filters, textIn(locale, "common.project"));
      await projectFilter.click();
      // Only a browser with the styled list puts it in the page; elsewhere the system draws it, out of axe's reach.
      if (await page.evaluate(() => CSS.supports("appearance", "base-select"))) {
        await expect(projectFilter.locator("option").first()).toBeVisible();
      }
      await expectNoSeriousViolations(page, `${locale} Sessions project filter list`, ".ui-select");
      await page.keyboard.press("Escape");

      await filters.getByRole("button", { name: textIn(locale, "sessions.moreFilters") }).click();
      await filters.locator('button[aria-haspopup="dialog"]').click();
      await expect(page.getByRole("button", { name: textIn(locale, "ui.previousMonth") })).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} Sessions date range menu`, dateMenuScope);
      await page.keyboard.press("Escape");

      await page.goto("/reports");
      await page.getByTestId("report-period-date-control").getByRole("button").click();
      await expect(page.getByRole("button", { name: textIn(locale, "ui.previousMonth") })).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} Reports date menu`, dateMenuScope);
    });

    test(`has no critical or serious axe violations in the mobile bottom navigation ${locale} @accessibility`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 375, height: 812 });
      await page.goto("/dashboard");
      const navigation = page.getByRole("navigation", { name: textIn(locale, "layout.mainMenu") });
      await expect(navigation).toBeVisible();
      await navMenu(page, locale, "nav.more").click();
      await expect(page.getByRole("menuitem").first()).toBeVisible();
      await expectNoSeriousViolations(page, `${locale} mobile bottom navigation`);
    });
  });
}

for (const locale of locales) {
  test(`command palette while it searches has no serious violations (${locale}) @accessibility`, async ({ page }) => {
    await useLocale(page, locale);
    // Never answered, so the palette stays in the searching state for the scan.
    await page.route("**/api/sessions?*q=*", () => undefined);
    await page.goto("/dashboard");
    await expect(page.locator(".workbench__find")).toBeVisible();
    await page.getByRole("button", { name: textIn(locale, "layout.searchSessionsKnowledgeOrJump") }).click();
    const palette = page.getByRole("dialog", { name: textIn(locale, "common.searchOrJumpToA") });
    await palette.getByRole("combobox").fill("orchard");
    await expect(palette.getByRole("status")).toHaveText(textIn(locale, "palette.searching"));

    await expectNoSeriousViolations(page, `searching palette ${locale}`, ".palette");
  });
}
