import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page, type Route } from "@playwright/test";
import { textIn, type Locale } from "./helpers/i18n.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

type Seeded = { first: string; second: string; firstTerm: string; secondTerm: string; secondId: string };

// Every name carries a run tag: browser projects and in-place retries share one server database.
async function seed(request: APIRequestContext): Promise<Seeded> {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const root = mkdtempSync(join(tmpdir(), "palette-terms-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name: `Palette Terms ${tag}`, rootPath: root } });
  const project = (await created.json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const firstTerm = `timezones${tag}`;
  const secondTerm = `checklist${tag}`;
  const titles = [`Fix weekly report ${firstTerm}`, `Update the release ${secondTerm}`] as const;
  const ids: string[] = [];
  for (const [index, title] of titles.entries()) {
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `palette-terms-${tag}-${index}`,
        title,
        summary: "Fictional session.",
        changedFiles: ["src/a.ts"],
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      },
    });
    expect(saved.ok(), await saved.text()).toBeTruthy();
    ids.push(((await saved.json()) as { session: { id: string } }).session.id);
  }
  for (const [term, title] of [
    [firstTerm, titles[0]],
    [secondTerm, titles[1]],
  ] as const) {
    await expect
      .poll(async () => {
        const found = await request.get("/api/sessions", { params: { q: term, pageSize: 5 } });
        return ((await found.json()) as { items: Array<{ title: string }> }).items.map((item) => item.title);
      })
      .toEqual([title]);
  }
  return { first: titles[0], second: titles[1], firstTerm, secondTerm, secondId: ids[1]! };
}

/** Holds every Session search for `term` until `release`, so "sent but unanswered" lasts as long as a test needs. */
async function holdSearch(page: Page, term: string) {
  const held: Route[] = [];
  await page.route(
    (url) => url.pathname === "/api/sessions" && url.searchParams.get("q") === term,
    (route) => void held.push(route),
  );
  return {
    sent: () => held.length,
    release: async () => {
      for (const route of held) await route.continue();
    },
  };
}

/**
 * The database is shared with the other test workers, and a write of theirs makes the page cancel the held search
 * and send it again. A stream that never speaks keeps the count of requests this test's own.
 */
async function muteChanges(page: Page) {
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      close() {}
    } as unknown as typeof EventSource;
  });
}

async function openPalette(page: Page, locale: Locale = "zh-TW") {
  // Today lays out as columns: its search box is in the list, and the navigation's own goes once the page is up.
  await expect(page.locator(".workbench__find")).toBeVisible();
  await page.getByRole("button", { name: textIn(locale, "layout.searchSessionsKnowledgeOrJump") }).click();
  const dialog = page.getByRole("dialog", { name: textIn(locale, "common.searchOrJumpToA") });
  return { dialog, input: dialog.getByRole("combobox") };
}

test("Enter and the mouse never reach the previous term's results @cross-browser", async ({ page, request }) => {
  const seeded = await seed(request);
  await muteChanges(page);
  await page.clock.install({ time: new Date("2026-11-30T09:00:00Z") });
  await page.goto("/dashboard");
  const held = await holdSearch(page, seeded.secondTerm);
  const { dialog, input } = await openPalette(page);
  const first = dialog.getByRole("option", { name: seeded.first });
  await input.fill(seeded.firstTerm);
  await page.clock.runFor(200);
  await expect(first).toHaveAttribute("aria-selected", "true");
  await page.clock.pauseAt(new Date("2026-11-30T10:00:00Z"));

  // Inside the debounce: the new term has not been sent.
  await input.fill(seeded.secondTerm);
  await expect(first).toHaveCount(0);
  await expect(dialog.getByRole("status")).toHaveText(textIn("zh-TW", "palette.searching"));
  await input.press("Enter");
  await expect(dialog).toBeVisible();
  expect(new URL(page.url()).searchParams.get("session")).toBeNull();
  expect(held.sent()).toBe(0);

  // Sent, not answered.
  await page.clock.runFor(200);
  await expect.poll(() => held.sent()).toBe(1);
  await input.press("Enter");
  await expect(dialog).toBeVisible();
  expect(new URL(page.url()).searchParams.get("session")).toBeNull();
  await expect(dialog.getByRole("status")).toHaveText(textIn("zh-TW", "palette.searching"));
  await expect(input).not.toHaveAttribute("aria-activedescendant");

  await held.release();
  const second = dialog.getByRole("option", { name: seeded.second });
  await expect(second).toHaveAttribute("aria-selected", "true");
  await expect(input).toHaveAttribute("aria-activedescendant", `palette-session-${seeded.secondId}`);
  await expect(dialog.getByRole("status")).toHaveCount(0);
  await input.press("Enter");
  await expect(page).toHaveURL(new RegExp(`[?&]session=${seeded.secondId}`));
});

test("the control: waiting for the new results opens them", async ({ page, request }) => {
  const seeded = await seed(request);
  await page.goto("/dashboard");
  const { dialog, input } = await openPalette(page);
  await input.fill(seeded.secondTerm);
  await expect(dialog.getByRole("option", { name: seeded.second })).toHaveAttribute("aria-selected", "true");
  await input.press("Enter");
  await expect(page).toHaveURL(new RegExp(`[?&]session=${seeded.secondId}`));
});

for (const locale of ["zh-TW", "en-US"] as const) {
  test(`the searching line fits a phone-wide palette (${locale})`, async ({ page, request }) => {
    const seeded = await seed(request);
    await muteChanges(page);
    await page.setViewportSize({ width: 375, height: 800 });
    await page.addInitScript((value) => window.localStorage.setItem("work-intelligence:locale", value), locale);
    await page.goto("/dashboard");
    const held = await holdSearch(page, seeded.secondTerm);
    const { dialog, input } = await openPalette(page, locale);
    await input.fill(seeded.secondTerm);
    await expect.poll(() => held.sent()).toBe(1);
    await expect(dialog.getByRole("status")).toHaveText(textIn(locale, "palette.searching"));
    const width = await dialog.evaluate((element) => [element.scrollWidth, element.clientWidth]);
    expect(width[0]).toBeLessThanOrEqual(width[1]!);
    await held.release();
  });
}

test("the palette opens on a page that never reports itself idle", async ({ page }) => {
  // A browser may give no idle time for many seconds; only the wait the page asks for is then kept.
  await page.addInitScript(() => {
    window.requestIdleCallback = (callback, options) =>
      options?.timeout === undefined
        ? 0
        : window.setTimeout(() => callback({ didTimeout: true, timeRemaining: () => 0 }), options.timeout);
  });
  await page.goto("/sessions");
  await expect(page.getByTestId("page-view")).toBeVisible();
  await page.keyboard.press("Control+k");
  await expect(page.getByRole("dialog").getByRole("combobox")).toBeVisible();
});
