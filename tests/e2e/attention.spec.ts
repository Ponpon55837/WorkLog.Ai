import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { AttentionList } from "../../packages/core/src/index.js";
import { filterSelect } from "./helpers/filter-select.js";
import { textIn, tt, type Locale } from "./helpers/i18n.js";
import { openOverview } from "./helpers/overview.js";

let fixture: { projectId: string; knowledgeId: string; root: string };

async function seed(request: APIRequestContext) {
  const root = mkdtempSync(join(tmpdir(), "attention-browser-fictional-"));
  const response = await request.post("/api/projects", { data: { name: "Attention Orchard", rootPath: root } });
  expect(response.ok()).toBeTruthy();
  const project = (await response.json()) as { id: string };
  expect((await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  let knowledgeId = "";
  for (const [key, body] of [
    ["original", "First fictional rule"],
    ["duplicate-title", "Second fictional rule"],
  ]) {
    const saved = await request.post("/api/knowledge", {
      data: {
        projectRoot: root,
        idempotencyKey: `rule-${key}`,
        kind: "gotcha",
        title: "Shared fictional title",
        body,
        appliesTo: ["src/fictional.ts"],
      },
    });
    expect(saved.ok()).toBeTruthy();
    if (key === "original") knowledgeId = ((await saved.json()) as { knowledge: { id: string } }).knowledge.id;
  }
  for (let i = 0; i < 2; i++) {
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `source-${root}-${i}`,
        title: `Fictional source ${i}`,
        summary: "Fictional source evidence.",
        changedFiles: ["src/fictional.ts"],
        verification: { status: "passed" },
        contradictedKnowledgeIds: i === 0 ? [knowledgeId] : [],
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: Array.from({ length: 20 }, (_, j) => ({
            text: `Orchard decision ${i}-${j} with a deliberately long source title to exercise responsive wrapping`,
            origin: "agent_autonomous",
          })),
          verification: [],
          nextSteps: [],
        },
      },
    });
    expect(saved.ok()).toBeTruthy();
  }
  return { projectId: project.id, knowledgeId, root };
}

async function expandDecisionGroup(box: Locator): Promise<void> {
  const group = box.getByTestId("attention-group");
  // A merged row opens on its title; one that heads the list on a wide screen is open already.
  const title = group.locator(".today-row__title").first();
  // The reader opens only after the page has chosen its first pointer, and with it what to unfold.
  await expect(box.page().getByTestId("attention-reader")).toBeVisible();
  if ((await title.getAttribute("aria-expanded")) !== "true") await title.click();
  await expect(group.getByRole("list")).toBeVisible();
}

// Design change: the actions that settle or move a reminder are in the reader's bar, not on the list row. Under 768px
// the reader takes the list's place, so it is opened from the first pointer and left with "back to the list".
async function openReader(page: Page, locale: Locale, width: number): Promise<Locator> {
  const reader = page.getByTestId("attention-reader");
  if (width < 768)
    await page
      .getByTestId("attention-box")
      .getByRole("button", { name: textIn(locale, "attention.readMore") })
      .click();
  await expect(reader).toBeVisible();
  return reader;
}

async function backToList(page: Page, locale: Locale, width: number): Promise<void> {
  if (width < 768)
    await page
      .getByTestId("attention-reader")
      .getByRole("button", { name: textIn(locale, "attention.backToList") })
      .click();
}

// Design change: the two filters are folded behind one button until asked for.
async function chooseView(
  box: Locator,
  locale: Locale,
  view: "attention.suppressedView" | "attention.visibleView",
): Promise<void> {
  const toggle = box.locator(".attention__toggle");
  if ((await toggle.getAttribute("aria-expanded")) !== "true") await toggle.click();
  await filterSelect(box, textIn(locale, "attention.view")).selectOption({ label: textIn(locale, view) });
}

test.beforeAll(async ({ request }) => {
  fixture = await seed(request);
});
test.afterAll(() => {
  if (fixture) rmSync(fixture.root, { recursive: true, force: true });
});

for (const locale of ["zh-TW", "en-US"] as const) {
  for (const width of [1440, 960, 375]) {
    test(`attention wraps and preserves scope ${locale} ${width} @cross-browser`, async ({ page }, testInfo) => {
      await page.addInitScript((locale: Locale) => localStorage.setItem("work-intelligence:locale", locale), locale);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision&attentionSize=50`);
      const box = page.getByTestId("attention-box");
      const list = box.getByRole("list", { name: textIn(locale, "attention.list") });
      await expect(list).toBeVisible();
      // The card is not counted again under "up next".
      const count = width < 768 ? "39" : "40";
      await expect(box.locator(".attention__count")).toHaveText(count);
      await expect(box.getByTestId("attention-group")).toHaveCount(0);
      // Design change: under 768px the first pointer is a card above the list, so the list holds the other 39.
      await expect(list.locator(":scope > li")).toHaveCount(width < 768 ? 39 : 40);
      await expect(box.locator("[data-row]")).toHaveCount(40);
      await expect(list).not.toHaveCSS("overflow-y", "auto");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const bounds = await box.boundingBox();
      expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1).toBeTruthy();
      const accessibility = await new AxeBuilder({ page }).include('[data-testid="attention-box"]').analyze();
      expect(accessibility.violations).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath("attention.png"), fullPage: true });
      await page.reload();
      await expect(box.locator(".attention__count")).toHaveText(count);
      await expect(page).toHaveURL(new RegExp(`attentionProject=${fixture.projectId}`));
    });
  }
}

test("jumps from the pending stat card to the needs-attention box @cross-browser", async ({ page }) => {
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision`);
  const box = page.getByTestId("attention-box");
  await expect(box).toContainText("40");
  // Design change: the number cards are in the week's overview, opened from the foot of the list.
  await openOverview(page);
  await page.getByTitle(tt("attention.jumpToNeedsAttention")).click();
  await expect(box).toBeFocused();
});

test("folds one project's decisions per page and states no count the page cannot prove @cross-browser", async ({
  page,
}) => {
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}`);
  const box = page.getByTestId("attention-box");
  const group = box.getByTestId("attention-group");
  await expect(group).toHaveCount(1);
  await expect(group).toContainText(tt("attention.groupTitlesPartial.decision"));
  await expect(group).toContainText("Attention Orchard");
  // The time beside the project name can hold the same digits.
  await expect(group).not.toContainText(/(?<!:)40/u);
  // Design change: the pages are turned from the fixed foot of the list, not from the end of the box.
  await expect(page.getByRole("button", { name: tt("ui.nextPage"), exact: true })).toBeVisible();
  await expandDecisionGroup(box);
  await expect(group.getByRole("listitem")).toHaveCount(4);
  await expect(group).toContainText(tt("attention.groupMoreUnknown"));
  await expect(group.getByRole("link", { name: tt("attention.openSource") }).first()).toHaveAttribute(
    "href",
    new RegExp(`/knowledge/decisions\\?project=${fixture.projectId}`),
  );
});

test("states the group count once the whole result fits on the page @cross-browser", async ({ page }) => {
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionSize=50`);
  const title = tt("attention.groupTitles.decision", { count: 40 });
  await expect(page.getByTestId("attention-box").getByTestId("attention-group").filter({ hasText: title })).toHaveCount(
    1,
  );
});

test("opens the exact Knowledge source despite duplicate titles, then restores navigation @cross-browser", async ({
  page,
}) => {
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=knowledge`);
  const box = page.getByTestId("attention-box");
  // Design change: the reader settles the reminder itself, so the way to its record is in the reader's menu.
  await box.locator(`[data-row*="${fixture.knowledgeId}"]`).getByRole("button").click();
  await page
    .getByTestId("attention-reader")
    .getByRole("button", { name: tt("attention.preferenceActions") })
    .click();
  await page.getByRole("menuitem", { name: tt("attention.detail.openKnowledge"), exact: true }).click();
  // Design change: the record stands beside the list instead of opening a history panel.
  const panel = page.getByTestId("knowledge-reader");
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("First fictional rule");
  await expect(panel).not.toContainText("Second fictional rule");
  // Escape has no panel to close: it puts focus on the row of the record on screen.
  await page.keyboard.press("Escape");
  // Two records share the title; the row is picked by the id the link named.
  await expect(page.locator(`[data-knowledge-id="${fixture.knowledgeId}"]`).getByRole("button")).toBeFocused();
  await page.goBack();
  await expect(box).toBeVisible();
});

test("failed or partial coverage never renders a healthy empty queue @cross-browser", async ({ page, request }) => {
  const response = await request.get(`/api/attention?projectId=${fixture.projectId}`);
  const body = (await response.json()) as AttentionList;
  await page.route("**/api/attention?*", (route) =>
    route.fulfill({
      json: {
        ...body,
        items: [],
        total: null,
        minimumTotal: 0,
        pageInfo: { ...body.pageInfo, total: 0 },
        groups: [
          { kind: "knowledge", state: "partial", total: null, examined: 200, available: 201 },
          { kind: "decision", state: "failed", total: null, examined: 0, available: 0 },
        ],
      },
    }),
  );
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}`);
  const box = page.getByTestId("attention-box");
  await expect(box).toContainText(tt("attention.unknownEmpty"));
  await expect(box).not.toContainText(tt("attention.empty"));
  await expect(box.getByRole("button", { name: tt("common.retry") })).toHaveCount(1);
  await expect(box.getByTestId("attention-partial")).toContainText(
    tt("attention.partialNotice", { examined: 200, available: 201 }),
  );
  await expect(box.getByRole("link", { name: tt("attention.viewAllInKnowledge") })).toBeVisible();
});

test("a partial source outside Knowledge links to its own page @cross-browser", async ({ page, request }) => {
  const response = await request.get(`/api/attention?projectId=${fixture.projectId}`);
  const body = (await response.json()) as AttentionList;
  await page.route("**/api/attention?*", (route) =>
    route.fulfill({
      json: {
        ...body,
        items: [],
        total: null,
        minimumTotal: 0,
        pageInfo: { ...body.pageInfo, total: 0 },
        groups: [{ kind: "outstanding", state: "partial", total: null, examined: 200, available: 201 }],
      },
    }),
  );
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}`);
  const notice = page.getByTestId("attention-partial");
  await expect(notice).toBeVisible();
  const own = tt("attention.viewAllOf", { source: tt("attention.kinds.outstanding") });
  await expect(notice.getByRole("link", { name: own })).toBeVisible();
  await expect(notice.getByRole("link", { name: tt("attention.viewAllInKnowledge") })).toHaveCount(0);
});

for (const locale of ["zh-TW", "en-US"] as const) {
  for (const width of [1440, 960, 375]) {
    test(`reminder display is reversible and never resolves sources ${locale} ${width} @cross-browser`, async ({
      page,
      request,
    }, testInfo) => {
      await page.addInitScript((locale) => localStorage.setItem("work-intelligence:locale", locale), locale);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision&attentionSize=50`);
      const box = page.getByTestId("attention-box");
      const list = box.getByRole("list", { name: textIn(locale, "attention.list") });
      await expect(box.locator(".attention__count")).toHaveText(width < 768 ? "39" : "40");
      await list.scrollIntoViewIfNeeded();
      let reader = await openReader(page, locale, width);
      await reader.getByRole("button", { name: textIn(locale, "attention.preferenceActions") }).click();
      await page.getByRole("menuitem", { name: textIn(locale, "attention.hide"), exact: true }).click();
      await backToList(page, locale, width);
      await expect(box).toContainText(textIn(locale, "attention.suppressedCount", { count: 1 }));
      await page.reload();
      await expect(box).toContainText(textIn(locale, "attention.suppressedCount", { count: 1 }));
      const source = (await (
        await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision`)
      ).json()) as AttentionList;
      expect(source.total).toBe(40);
      expect(source.items.length).toBe(20);
      await chooseView(box, locale, "attention.suppressedView");
      await expect(page).toHaveURL(/attentionView=suppressed/);
      reader = await openReader(page, locale, width);
      await expect(reader.getByRole("button", { name: textIn(locale, "attention.restore"), exact: true })).toHaveCount(
        1,
      );
      expect(
        (
          await new AxeBuilder({ page })
            .include('[data-testid="attention-box"]')
            .include('[data-testid="attention-reader"]')
            .analyze()
        ).violations,
      ).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await reader.screenshot({ path: testInfo.outputPath("preferences.png") });
      await reader.getByRole("button", { name: textIn(locale, "attention.restore"), exact: true }).click();
      await backToList(page, locale, width);
      await expect(box).toContainText(textIn(locale, "attention.noSuppressed"));
      await chooseView(box, locale, "attention.visibleView");
      reader = await openReader(page, locale, width);
      await reader.getByRole("button", { name: textIn(locale, "attention.snooze"), exact: true }).click();
      await backToList(page, locale, width);
      await expect(box).toContainText(textIn(locale, "attention.suppressedCount", { count: 1 }));
      await chooseView(box, locale, "attention.suppressedView");
      const hidden = (await (
        await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision&view=suppressed`)
      ).json()) as AttentionList;
      expect(hidden.items[0]?.preference?.state).toBe("snoozed");
      expect(Date.parse(hidden.items[0]!.preference!.snoozedUntil!) - Date.now()).toBeGreaterThan(6 * 86400000);
      reader = await openReader(page, locale, width);
      await reader.getByRole("button", { name: textIn(locale, "attention.restore"), exact: true }).click();
      await backToList(page, locale, width);
      await expect(box).toContainText(textIn(locale, "attention.noSuppressed"));
    });
  }
}

for (const locale of ["zh-TW", "en-US"] as const) {
  for (const width of [960, 375]) {
    test(`the actions of a snoozed reminder stay inside the box ${locale} ${width} @cross-browser`, async ({
      page,
      request,
    }) => {
      await page.addInitScript((value: string) => localStorage.setItem("work-intelligence:locale", value), locale);
      await page.setViewportSize({ width, height: 900 });
      const source = (await (
        await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision`)
      ).json()) as AttentionList;
      await page.route("**/api/attention?*view=suppressed*", async (route) => {
        const preference = { ...source.items[0]!.preference, state: "snoozed", snoozedUntil: "2026-11-30T22:48:00Z" };
        const items = [{ ...source.items[0]!, preference }];
        await route.fulfill({ json: { ...source, total: 1, items, pageInfo: { ...source.pageInfo, total: 1 } } });
      });
      await page.goto(
        `/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision&attentionView=suppressed`,
      );
      // Design change: restore is in the reader, which also states how long it is put off; the way to the record
      // moved into the reader's menu.
      const reader = await openReader(page, locale, width);
      const restore = reader.getByRole("button", { name: textIn(locale, "attention.restore"), exact: true });
      const open = reader.getByRole("button", { name: textIn(locale, "attention.preferenceActions") });
      const note = reader
        .locator("dt", { hasText: textIn(locale, "attention.snoozedLabel") })
        .locator("xpath=following-sibling::dd")
        .filter({ visible: true });
      await expect(restore).toBeVisible();

      // The width of the date depends on the machine's fonts, so longer texts stand in for wider ones.
      for (const repeat of [1, 3, 12]) {
        await note.evaluate(
          (element, times) => (element.textContent = `${element.textContent} `.repeat(times)),
          repeat,
        );
        const bounds = (await reader.boundingBox())!;
        for (const action of [note, restore, open]) {
          const own = (await action.boundingBox())!;
          expect(own.x).toBeGreaterThanOrEqual(bounds.x);
          expect(own.x + own.width).toBeLessThanOrEqual(bounds.x + bounds.width);
        }
        await restore.click({ trial: true });
        await open.click({ trial: true });
      }
    });
  }
}

test("the actions of a project group stay inside the box beside any label en-US 375 @cross-browser", async ({
  page,
}) => {
  await page.addInitScript(() => localStorage.setItem("work-intelligence:locale", "en-US"));
  await page.setViewportSize({ width: 375, height: 900 });
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}`);
  const box = page.getByTestId("attention-box");
  const expand = box.getByTestId("attention-group").locator(".today-row__title").first();
  await expect(expand).toBeVisible();
  // Design change: a group is a list row like the others, and its second line carries what the label used to.
  const row = box.getByTestId("attention-group").locator(".today-row").first();
  const open = row.getByRole("link", { name: textIn("en-US", "attention.openSource"), exact: true });
  const label = row.locator(".today-row__sub");
  await label.evaluate((element) => (element.textContent = `${element.textContent} `.repeat(2)));

  const bounds = (await box.boundingBox())!;
  for (const action of [expand, open]) {
    const own = (await action.boundingBox())!;
    expect(own.x).toBeGreaterThanOrEqual(bounds.x);
    expect(own.x + own.width).toBeLessThanOrEqual(bounds.x + bounds.width);
    await action.click({ trial: true });
  }
});

test("stale reminder save keeps the row and exposes refresh @cross-browser", async ({ page }) => {
  await page.route("**/api/attention/preferences", (route) =>
    route.fulfill({ status: 409, json: { code: "conflict", error: "Source changed. Refresh before saving." } }),
  );
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision`);
  const reader = page.getByTestId("attention-reader");
  const actions = reader.getByRole("button", { name: tt("attention.preferenceActions") });
  await actions.click();
  await page.getByRole("menuitem", { name: tt("attention.hide"), exact: true }).click();
  await expect(reader.getByRole("alert")).toBeVisible();
  await expect(reader).toContainText(tt("format.theDataChangedRefreshAnd"));
  await expect(actions).toBeVisible();
  await expect(reader.getByRole("button", { name: tt("common.refresh"), exact: true })).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});
