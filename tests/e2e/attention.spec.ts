import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type APIRequestContext, type Locator } from "@playwright/test";
import type { AttentionPage } from "../../packages/core/src/index.js";
import { textIn, tt, type Locale } from "./helpers/i18n.js";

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

async function expandDecisionGroup(box: Locator, locale: Locale = "zh-TW"): Promise<void> {
  const group = box.getByTestId("attention-group");
  await group.getByRole("button", { name: textIn(locale, "attention.expandGroup", { count: 3 }) }).click();
  await expect(group.getByRole("list")).toBeVisible();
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
      await expect(box).toContainText("40");
      await expect(box.getByTestId("attention-group")).toHaveCount(0);
      await expect(list.locator(":scope > li")).toHaveCount(40);
      await expect(list).not.toHaveCSS("overflow-y", "auto");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const bounds = await box.boundingBox();
      expect(bounds && bounds.x >= 0 && bounds.x + bounds.width <= width + 1).toBeTruthy();
      const accessibility = await new AxeBuilder({ page }).include('[data-testid="attention-box"]').analyze();
      expect(accessibility.violations).toEqual([]);
      await page.screenshot({ path: testInfo.outputPath("attention.png"), fullPage: true });
      await page.reload();
      await expect(box).toContainText("40");
      await expect(page).toHaveURL(new RegExp(`attentionProject=${fixture.projectId}`));
    });
  }
}

test("jumps from the pending stat card to the needs-attention box @cross-browser", async ({ page }) => {
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision`);
  const box = page.getByTestId("attention-box");
  await expect(box).toContainText("40");
  await page.getByTitle(tt("attention.jumpToNeedsAttention")).click();
  await expect(box).toBeFocused();
});

test("folds one project's decisions, and counts them once every batch is read @cross-browser", async ({
  page,
  request,
}) => {
  // The server answers in smaller batches than the page asks for, so the list does not fit in one.
  await page.route("**/api/attention?*", (route) =>
    route.continue({ url: route.request().url().replace("limit=50", "limit=20") }),
  );
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}`);
  const box = page.getByTestId("attention-box");
  const group = box.getByTestId("attention-group");
  const shown = box.getByTestId("attention-shown");
  const more = box.getByTestId("attention-more");
  await expect(group).toHaveCount(1);
  await expect(group).toContainText(tt("attention.groupTitlesPartial.decision", { project: "Attention Orchard" }));
  await expect(group).not.toContainText("40");
  await expect(box.getByTestId("attention-merged")).toBeVisible();
  const { total } = (await (
    await request.get(`/api/attention?projectId=${fixture.projectId}`)
  ).json()) as AttentionPage;
  await expect(shown).toHaveText(tt("attention.shownOf", { shown: 20, count: total! }));
  await expandDecisionGroup(box);
  await expect(group.getByRole("listitem")).toHaveCount(4);
  await expect(group).toContainText(tt("attention.groupMoreUnknown"));
  await expect(group.getByRole("link", { name: tt("attention.openSource") }).first()).toHaveAttribute(
    "href",
    new RegExp(`/knowledge/decisions\\?project=${fixture.projectId}`),
  );

  await more.click();
  await expect(shown).toHaveText(tt("attention.shownOf", { shown: 40, count: total! }));
  await more.click();
  await expect(shown).toHaveText(tt("attention.shownOf", { shown: total!, count: total! }));
  await expect(more).toHaveCount(0);
  const title = tt("attention.groupTitles.decision", { project: "Attention Orchard", count: 40 });
  await expect(group.filter({ hasText: title })).toHaveCount(1);
});

test("opens the exact Knowledge source despite duplicate titles, then restores navigation @cross-browser", async ({
  page,
}) => {
  await page.goto(`/dashboard?attentionProject=${fixture.projectId}&attentionKind=knowledge`);
  const box = page.getByTestId("attention-box");
  await box.locator(`a[href*="knowledge=${fixture.knowledgeId}"]`).click();
  const panel = page.getByRole("dialog", { name: tt("knowledge.knowledgeChangeHistory") });
  await expect(panel).toBeVisible();
  await expect(panel).toContainText("First fictional rule");
  await expect(panel).not.toContainText("Second fictional rule");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(page).not.toHaveURL(/knowledge=/);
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

test("while a source is still being prepared, the overview card and the sidebar say the count may be short @cross-browser", async ({
  page,
  request,
}) => {
  const response = await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision&limit=1`);
  const body = (await response.json()) as AttentionPage;
  await page.route("**/api/attention?*", (route) =>
    route.fulfill({ json: { ...body, total: 2, groups: [{ kind: "knowledge", state: "pending", total: 0 }] } }),
  );
  await page.goto("/dashboard");

  const short = tt("attention.waitingForYouIncomplete", { count: 2 });
  await expect(page.locator("main")).toContainText(short);
  await expect(page.getByTestId("nav-dashboard")).toHaveAttribute("title", short);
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
  await expect(box.getByRole("button", { name: tt("attention.viewPutAway", { count: 5_000 }) })).toBeVisible();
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
      const putAway = box.getByRole("button", { name: textIn(locale, "attention.viewPutAway", { count: 1 }) });
      const anyView = box.getByRole("button", { name: new RegExp(`^${textIn(locale, "attention.view")}`) }).or(putAway);
      await expect(box).toContainText("40");
      await list.scrollIntoViewIfNeeded();
      await box
        .getByRole("button", { name: textIn(locale, "attention.preferenceActions") })
        .first()
        .click();
      await page.getByRole("menuitem", { name: textIn(locale, "attention.hide"), exact: true }).click();
      await expect(putAway).toBeVisible();
      await page.reload();
      await expect(putAway).toBeVisible();
      const source = (await (
        await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision`)
      ).json()) as AttentionPage;
      expect(source).toMatchObject({ total: 39, suppressedCount: 1 });
      expect(source.items.length).toBe(20);
      await anyView.click();
      await page.getByRole("menuitemradio", { name: textIn(locale, "attention.suppressedView"), exact: true }).click();
      await expect(page).toHaveURL(/attentionView=suppressed/);
      await expect(box.getByRole("button", { name: textIn(locale, "attention.restore"), exact: true })).toHaveCount(1);
      expect((await new AxeBuilder({ page }).include('[data-testid="attention-box"]').analyze()).violations).toEqual(
        [],
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      await box.scrollIntoViewIfNeeded();
      await box.screenshot({ path: testInfo.outputPath("preferences.png") });
      await box.getByRole("button", { name: textIn(locale, "attention.restore"), exact: true }).click();
      await expect(box).toContainText(textIn(locale, "attention.noSuppressed"));
      await anyView.click();
      await page.getByRole("menuitemradio", { name: textIn(locale, "attention.visibleView"), exact: true }).click();
      await box
        .getByRole("button", { name: textIn(locale, "attention.preferenceActions") })
        .first()
        .click();
      await page.getByRole("menuitem", { name: textIn(locale, "attention.snooze"), exact: true }).click();
      await expect(putAway).toBeVisible();
      await anyView.click();
      await page.getByRole("menuitemradio", { name: textIn(locale, "attention.suppressedView"), exact: true }).click();
      const hidden = (await (
        await request.get(`/api/attention?projectId=${fixture.projectId}&kind=decision&view=suppressed`)
      ).json()) as AttentionPage;
      expect(hidden.items[0]?.preference?.state).toBe("snoozed");
      expect(Date.parse(hidden.items[0]!.preference!.snoozedUntil!) - Date.now()).toBeGreaterThan(6 * 86400000);
      await box.getByRole("button", { name: textIn(locale, "attention.restore"), exact: true }).click();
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
      ).json()) as AttentionPage;
      await page.route("**/api/attention?*view=suppressed*", async (route) => {
        const preference = { ...source.items[0]!.preference, state: "snoozed", snoozedUntil: "2026-11-30T22:48:00Z" };
        const items = [{ ...source.items[0]!, preference }];
        await route.fulfill({ json: { ...source, items, suppressedCount: 1, completeness: { state: "complete" } } });
      });
      await page.goto(
        `/dashboard?attentionProject=${fixture.projectId}&attentionKind=decision&attentionView=suppressed`,
      );
      const box = page.getByTestId("attention-box");
      const restore = box.getByRole("button", { name: textIn(locale, "attention.restore"), exact: true });
      const open = box.getByRole("link", { name: textIn(locale, "attention.openSource"), exact: true });
      const note = box.locator(".attention-row__note");
      await expect(restore).toBeVisible();

      // The width of the date depends on the machine's fonts, so longer texts stand in for wider ones.
      for (const repeat of [1, 3, 12]) {
        await note.evaluate(
          (element, times) => (element.textContent = `${element.textContent} `.repeat(times)),
          repeat,
        );
        const bounds = (await box.boundingBox())!;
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
  const expand = box.getByRole("button", { name: textIn("en-US", "attention.expandGroup", { count: 3 }) });
  await expect(expand).toBeVisible();
  const row = box.locator(".attention__group-row").first();
  const open = row.getByRole("link", { name: textIn("en-US", "attention.openSource"), exact: true });
  const label = row.locator(".ui-label");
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
  const box = page.getByTestId("attention-box");
  await box
    .getByRole("button", { name: tt("attention.preferenceActions") })
    .first()
    .click();
  await page.getByRole("menuitem", { name: tt("attention.hide"), exact: true }).click();
  await expect(box.getByRole("alert")).toBeVisible();
  await expect(box).toContainText(tt("format.theDataChangedRefreshAnd"));
  await expect(box.getByRole("button", { name: tt("attention.preferenceActions") }).first()).toBeVisible();
  await expect(box.getByRole("button", { name: tt("common.refresh"), exact: true })).toBeVisible();
  await page.unrouteAll({ behavior: "wait" });
});
