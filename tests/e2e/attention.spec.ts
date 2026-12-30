import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import type { AttentionItem, AttentionPage } from "../../packages/core/src/index.js";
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

/**
 * The reader of the reminder that was put away. A wide reader can still hold the one that was read before the view
 * changed, with a "restore" of its own, so the row is chosen and the reader is waited for by its title.
 */
async function openPutAway(page: Page, locale: Locale, width: number, title: string): Promise<Locator> {
  if (width >= 768) await page.getByTestId("attention-box").getByRole("button", { name: title, exact: true }).click();
  const reader = await openReader(page, locale, width);
  await expect(reader.getByRole("heading", { name: title, exact: true })).toBeVisible();
  return reader;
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
      await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision`);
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

test("a source that failed or may lack some never renders a healthy empty queue @cross-browser", async ({
  page,
  request,
}) => {
  const response = await request.get(`/api/attention?projectId=${fixture.projectId}`);
  const body = (await response.json()) as AttentionPage;
  await page.route("**/api/attention?*", (route) =>
    route.fulfill({
      json: {
        ...body,
        items: [],
        completeness: { state: "complete" },
        total: 0,
        groups: [
          { kind: "knowledge", state: "pending", total: 0 },
          { kind: "decision", state: "failed" },
        ],
      },
    }),
  );
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}`);
  const box = page.getByTestId("attention-box");
  await expect(box).toContainText(tt("attention.unknownEmpty"));
  await expect(box).not.toContainText(tt("attention.empty"));
  await expect(box.getByRole("button", { name: tt("common.retry") })).toHaveCount(1);
  await expect(box.getByTestId("attention-pending")).toHaveText(
    tt("attention.sourcePending", { source: tt("attention.kinds.knowledge") }),
  );
});

test("while a source is still being prepared, the overview card says the count may be short @cross-browser", async ({
  page,
  request,
}) => {
  const response = await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision&limit=1`);
  const body = (await response.json()) as AttentionPage;
  await page.route("**/api/attention?*", (route) =>
    route.fulfill({ json: { ...body, total: 2, groups: [{ kind: "knowledge", state: "pending", total: 0 }] } }),
  );
  await page.goto("/dashboard");
  await openOverview(page);

  await expect(page.getByTestId("today-overview")).toContainText(tt("attention.waitingForYouIncomplete", { count: 2 }));
});

test("a later page that could not read a kind is said so, beside how much of the list is shown @cross-browser", async ({
  page,
  request,
}) => {
  const response = await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision&limit=1`);
  const body = (await response.json()) as AttentionPage;
  await page.route("**/api/attention?*", (route) =>
    route.fulfill({
      json: new URL(route.request().url()).searchParams.has("cursor")
        ? { ...body, items: [], groups: [{ kind: "decision", state: "failed" }], completeness: { state: "complete" } }
        : { ...body, total: 3, completeness: { state: "partial", reason: "work_budget", nextCursor: "fictional" } },
    }),
  );
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision`);
  const box = page.getByTestId("attention-box");
  await box.getByTestId("attention-more").click();
  await expect(box.getByRole("status")).toContainText(
    tt("attention.sourceFailed", { source: tt("attention.kinds.decision") }),
  );
  await expect(box.getByTestId("attention-shown")).toHaveText(tt("attention.shownOf", { shown: 1, count: 3 }));
});

test("a page that examined only what is put away is read on from, not shown as an empty queue @cross-browser", async ({
  page,
  request,
}) => {
  const response = await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision&limit=1`);
  const body = (await response.json()) as AttentionPage;
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/attention?*", async (route) => {
    if (!new URL(route.request().url()).searchParams.has("cursor"))
      return route.fulfill({
        json: {
          ...body,
          items: [],
          total: 1,
          suppressedCount: 5_000,
          completeness: { state: "partial", reason: "work_budget", nextCursor: "fictional" },
        },
      });
    await held;
    return route.fulfill({ json: { ...body, completeness: { state: "complete" } } });
  });
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision`);
  const box = page.getByTestId("attention-box");
  await expect(box.getByTestId("attention-filters")).toContainText(tt("attention.putAway", { count: 5_000 }));
  await expect(box.locator(".ui-skeleton")).toBeVisible();
  await expect(box).not.toContainText(tt("attention.empty"));
  await expect(box).not.toContainText(tt("attention.allSuppressed", { count: 5_000 }));
  release();
  await expect(box.getByRole("list", { name: tt("attention.list") }).locator(":scope > li")).toHaveCount(1);
});

for (const locale of ["zh-TW", "en-US"] as const) {
  for (const width of [1440, 960, 375]) {
    test(`reminder display is reversible and never resolves sources ${locale} ${width} @cross-browser`, async ({
      page,
      request,
    }, testInfo) => {
      await page.addInitScript((locale) => localStorage.setItem("work-intelligence:locale", locale), locale);
      await page.setViewportSize({ width, height: 900 });
      await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision`);
      const box = page.getByTestId("attention-box");
      const list = box.getByRole("list", { name: textIn(locale, "attention.list") });
      const putAway = box.getByTestId("attention-filters").getByText(textIn(locale, "attention.putAway", { count: 1 }));
      await expect(box.locator(".attention__count")).toHaveText(width < 768 ? "39" : "40");
      await list.scrollIntoViewIfNeeded();
      let reader = await openReader(page, locale, width);
      const title = await reader.getByRole("heading").first().innerText();
      await reader.getByRole("button", { name: textIn(locale, "attention.preferenceActions") }).click();
      await page.getByRole("menuitem", { name: textIn(locale, "attention.hide"), exact: true }).click();
      await backToList(page, locale, width);
      await expect(putAway).toBeVisible();
      await page.reload();
      await expect(putAway).toBeVisible();
      const source = (await (
        await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision`)
      ).json()) as AttentionPage;
      expect(source).toMatchObject({ total: 39, suppressedCount: 1 });
      expect(source.items.length).toBe(39);
      await chooseView(box, locale, "attention.suppressedView");
      await expect(page).toHaveURL(/attentionView=suppressed/);
      reader = await openPutAway(page, locale, width, title);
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
      const snoozed = await reader.getByRole("heading").first().innerText();
      await reader.getByRole("button", { name: textIn(locale, "attention.snooze"), exact: true }).click();
      await backToList(page, locale, width);
      await expect(putAway).toBeVisible();
      await chooseView(box, locale, "attention.suppressedView");
      const hidden = (await (
        await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision&view=suppressed`)
      ).json()) as { items: AttentionItem[] };
      expect(hidden.items[0]?.preference?.state).toBe("snoozed");
      expect(Date.parse(hidden.items[0]!.preference!.snoozedUntil!) - Date.now()).toBeGreaterThan(6 * 86400000);
      reader = await openPutAway(page, locale, width, snoozed);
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
      ).json()) as { items: AttentionItem[] };
      await page.route("**/api/attention?*view=suppressed*", async (route) => {
        const preference = { ...source.items[0]!.preference, state: "snoozed", snoozedUntil: "2026-11-30T22:48:00Z" };
        const items = [{ ...source.items[0]!, preference }];
        await route.fulfill({ json: { ...source, items, suppressedCount: 1, completeness: { state: "complete" } } });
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
  await page.unrouteAll({ behavior: "ignoreErrors" });
});
