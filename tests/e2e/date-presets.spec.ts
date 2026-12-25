import { randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { textIn, tt, type MessageKey } from "./helpers/i18n.js";

const runId = randomUUID().slice(0, 8);
// Midday in Taipei is the same calendar day for a server in any zone from UTC-4 to UTC+8.
const days = ["2026-11-24", "2026-11-25", "2026-11-30", "2026-12-01"] as const;
const titleOf = (day: string) => `Date preset fictional work ${day} ${runId}`;
const itemOf = (day: string) => `Follow up the fictional ${day} work ${runId}`;
const eve = new Date("2026-11-30T23:55:00+08:00");
const morning = new Date("2026-12-01T00:10:00+08:00");
// What each preset means when clicked on 2026-12-01.
const presets: ReadonlyArray<readonly [MessageKey, string, string]> = [
  ["common.today", "2026-12-01", "2026-12-01"],
  ["common.yesterday", "2026-11-30", "2026-11-30"],
  ["ui.last7Days", "2026-11-25", "2026-12-01"],
  ["common.thisMonth", "2026-12-01", "2026-12-01"],
];

// As the overview header writes it, in the zone the page runs in.
const monthDay = (at: Date) =>
  tt("dashboard.todayHeading", {
    // The app sets numbers off from 月 and 日.
    date: new Intl.DateTimeFormat("zh-TW", { month: "long", day: "numeric", timeZone: "Asia/Taipei" })
      .format(at)
      .replace(/(\d) ?([月日]) ?/g, "$1 $2 ")
      .trim(),
  });

let projectId = "";

test.use({ timezoneId: "Asia/Taipei" });

test.beforeAll(async ({ request }) => {
  const root = mkdtempSync(join(tmpdir(), "date-presets-fictional-"));
  const project = await request.post("/api/projects", { data: { name: `Date Presets ${runId}`, rootPath: root } });
  expect(project.ok(), await project.text()).toBeTruthy();
  projectId = ((await project.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  for (const day of days) {
    const finalized = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `date-presets-${runId}-${day}`,
        title: titleOf(day),
        summary: "Fictional record for the date preset checks.",
        changedFiles: ["src/orchard.ts"],
        verification: { status: "passed", summary: "Fictional checks passed." },
        workSummary: {
          outcomes: ["Done."],
          scope: ["Dates."],
          decisions: [],
          verification: ["Fictional checks passed."],
          nextSteps: [itemOf(day)],
        },
        completedAt: `${day}T12:00:00+08:00`,
      },
    });
    expect(finalized.ok(), await finalized.text()).toBeTruthy();
  }
});

async function expectDays(page: Page, from: string, to: string, textOf: (day: string) => string): Promise<void> {
  // Counted among the rows: the reader beside either list repeats the one it shows.
  const listed = page.getByTestId(textOf === titleOf ? "session-row" : "outstanding-item");
  for (const day of days) {
    await expect(listed.getByText(textOf(day))).toHaveCount(day >= from && day <= to ? 1 : 0);
  }
}

const views = [
  {
    name: "work history",
    path: () => `/sessions?project=${projectId}`,
    trigger: tt("ui.date"),
    keys: ["from", "to"],
    textOf: titleOf,
  },
  {
    name: "open items",
    path: () => `/sessions/outstanding?itemProject=${projectId}`,
    trigger: tt("outstanding.sourceSessionDate"),
    keys: ["itemFrom", "itemTo"],
    textOf: itemOf,
  },
] as const;

for (const view of views) {
  test(`${view.name}: presets clicked after midnight use the new day`, async ({ page }) => {
    await page.clock.install({ time: eve });
    await page.goto(view.path());
    // The trigger reads as the applied preset once a range is chosen, so it is found by place, not by name.
    const trigger = page.locator(".ui-date-range__trigger");
    const panel = page.getByRole("dialog");
    // The work history keeps its date filter behind "more filters".
    if (view.name === "work history") await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
    await expect(trigger).toHaveText(view.trigger);
    await trigger.click();
    await page.keyboard.press("Escape");
    await expect(panel).toHaveCount(0);
    await page.clock.setFixedTime(morning);

    for (const [preset, from, to] of presets) {
      await trigger.click();
      await panel.getByRole("button", { name: tt(preset), exact: true }).click();
      await expect.poll(() => new URL(page.url()).searchParams.get(view.keys[0])).toBe(from);
      await expect.poll(() => new URL(page.url()).searchParams.get(view.keys[1])).toBe(to);
      await expectDays(page, from, to, view.textOf);
    }
  });
}

test("a menu left open across midnight applies the new day", async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 800 });
  await page.clock.install({ time: eve });
  await page.goto(`/sessions?project=${projectId}`);
  await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
  await page.locator(".ui-date-range__trigger").click();
  await page.clock.setFixedTime(morning);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt("common.today"), exact: true })
    .click();

  await expect.poll(() => new URL(page.url()).searchParams.get("from")).toBe("2026-12-01");
  await expectDays(page, "2026-12-01", "2026-12-01", titleOf);
});

for (const locale of ["zh-TW", "en-US"] as const) {
  test(`an applied range stays and is renamed once the day has passed (${locale})`, async ({ page }) => {
    await page.addInitScript((value) => window.localStorage.setItem("work-intelligence:locale", value), locale);
    await page.clock.install({ time: eve });
    await page.goto(`/sessions?project=${projectId}&from=2026-11-30&to=2026-11-30`);
    const trigger = page.locator(".ui-date-range__trigger");
    await expect(trigger).toHaveText(textIn(locale, "common.today"));
    const group = page.locator(".ui-group-label");
    await expect(group).toContainText(textIn(locale, "common.today"));

    // Runs the clock through midnight without any click, focus or visibility change.
    await page.clock.runFor("15:00");

    await expect(trigger).toHaveText(textIn(locale, "common.yesterday"));
    await expect(group).toContainText(textIn(locale, "common.yesterday"));
    expect(new URL(page.url()).searchParams.get("from")).toBe("2026-11-30");
    expect(new URL(page.url()).searchParams.get("to")).toBe("2026-11-30");
    await expectDays(page, "2026-11-30", "2026-11-30", titleOf);
  });
}

test("a report date chosen as yesterday stays in the address after midnight", async ({ page }) => {
  await page.clock.install({ time: eve });
  await page.goto(`/reports?project=${projectId}&period=day`);
  await expect(page.locator(".ui-date-range__trigger")).toHaveText("2026/11/30");
  expect(new URL(page.url()).searchParams.get("date")).toBeNull();

  await page.clock.runFor("15:00");

  await expect.poll(() => new URL(page.url()).searchParams.get("date")).toBe("2026-11-30");
  await expect(page.locator(".ui-date-range__trigger")).toHaveText("2026/11/30");
});

test("the overview moves to the new day at midnight", async ({ page }) => {
  await page.clock.install({ time: eve });
  await page.goto("/dashboard");
  // Design change: the calendar is in the overview, and the date is in the page's heading.
  await page.getByRole("button", { name: tt("dashboard.openOverview") }).click();
  const today = page.locator(".activity__cell--today");
  await expect(today).toHaveAttribute("data-date", "2026-11-30");
  await expect(page.getByRole("heading", { name: monthDay(eve), exact: true })).toBeVisible();
  // The new day's counts never arrive, so the calendar has to move on the date alone.
  await page.route("**/api/insights/activity*", () => undefined);

  await page.clock.runFor("15:00");

  await expect(today).toHaveAttribute("data-date", "2026-12-01");
  await expect(page.getByRole("heading", { name: monthDay(morning), exact: true })).toBeVisible();
});
