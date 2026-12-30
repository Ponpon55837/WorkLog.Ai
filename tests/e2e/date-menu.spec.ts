import { expect, test, type Locator, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

async function openDateMenu(page: Page): Promise<Locator> {
  await page.goto("/sessions");
  await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
  await page.getByRole("button", { name: tt("ui.date") }).click();
  const menu = page.getByRole("dialog", { name: tt("ui.chooseDateRange") });
  await expect(menu).toBeVisible();
  return menu;
}

test("starts the weeks of the date menu on Monday @cross-browser", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-18T12:00:00"));
  const menu = await openDateMenu(page);
  // 2024-01-01 is a Monday.
  const narrow = new Intl.DateTimeFormat("zh-TW", { weekday: "narrow" });
  await expect(menu.locator(".ui-date-range__weekdays span")).toHaveText(
    Array.from({ length: 7 }, (_, day) => narrow.format(new Date(2024, 0, 1 + day))),
  );
  // March 2026 begins on a Sunday, so the grid begins on the Monday of the week before.
  const days = menu.locator(".ui-date-range__grid button");
  await expect(days.first()).toHaveText("23");
  await expect(days.nth(6)).toHaveText("1");
});

test("keeps the date menu inside a short window, scrolling to the rest @cross-browser", async ({ page }) => {
  for (const viewport of [
    { width: 1093, height: 510 },
    { width: 1280, height: 360 },
  ]) {
    await page.setViewportSize(viewport);
    const menu = await openDateMenu(page);
    await expect
      .poll(async () => {
        const box = await menu.boundingBox();
        return box ? box.y >= 0 && box.y + box.height <= viewport.height : false;
      })
      .toBe(true);
    // The last day of the grid is the farthest thing down: scrolling the menu alone brings it into the window.
    const last = menu.locator(".ui-date-range__grid button").last();
    await last.scrollIntoViewIfNeeded();
    await expect(last).toBeInViewport({ ratio: 1 });
    await last.click();
  }
});

for (const [query, shown] of [
  ["from=abc", undefined],
  ["from=2026-02-31&to=2026-13-01", undefined],
  ["from=&to=", undefined],
  ["to=2026-03-18", "… – 2026/03/18"],
] as const) {
  test(`the date menu opens on an address with ${query}`, async ({ page }) => {
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    const asked: string[] = [];
    page.on("request", (request) => {
      if (new URL(request.url()).pathname === "/api/sessions") asked.push(new URL(request.url()).search);
    });
    await page.goto(`/sessions?${query}`);
    const trigger = page.getByRole("button", { name: shown ?? tt("ui.date"), expanded: false });
    // A date that is set opens the filters by itself.
    if (!shown) await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
    await trigger.click();

    const menu = page.getByRole("dialog", { name: tt("ui.chooseDateRange") });
    await expect(menu.locator(".ui-date-range__grid button")).toHaveCount(42);
    await expect(menu.getByText("Invalid Date")).toHaveCount(0);
    await expect(menu.getByText("NaN")).toHaveCount(0);
    expect(errors).toEqual([]);
    expect(asked.filter((search) => /abc|2026-02-31|2026-13-01/.test(search))).toEqual([]);
  });
}

test("a report address with a day that does not exist shows today's report", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-03-18T12:00:00"));
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/reports");
  await page.goto("/reports?period=day&date=2026-02-31");

  expect((await answered).url()).toContain("2026-03-18");
  expect(errors).toEqual([]);
});
