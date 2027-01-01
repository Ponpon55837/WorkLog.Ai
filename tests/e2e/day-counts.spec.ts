// Every place that says how many works a day or a week has says what opening it shows. The works are random (finished,
// in progress, voided, of two projects) and the expected numbers are added up here. Synthetic data only.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { send } from "./click-a/shop.js";
import { tt } from "./helpers/i18n.js";
import { openOverview } from "./helpers/overview.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

interface Work {
  project: string;
  date: string;
  state: "finished" | "in_progress" | "voided";
}

// A Sunday, so its whole week can be opened.
const TODAY = "2026-11-15";
const WEEKS = 8;
const STATUSES = ["passed", "failed", "not_run", "in_progress"] as const;

const WEEK = Array.from({ length: 7 }, (_, index) => dayBefore(TODAY, 6 - index));

let server: OwnServer;
const roots: string[] = [];

test.beforeEach(async () => {
  server = await startOwnServer("day-counts");
});

test.afterEach(async () => {
  await server.stop();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});

function dayBefore(date: string, days: number): string {
  return new Date(Date.parse(`${date}T12:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);
}

/** Numbers from 0 to 1, the same ones for the same seed. */
function randomFrom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 48_271) % 2_147_483_647;
    return state / 2_147_483_647;
  };
}

async function fill(request: APIRequestContext, seed: number): Promise<Work[]> {
  const random = randomFrom(seed);
  const pick = (count: number) => Math.floor(random() * count);
  const projects: { id: string; root: string }[] = [];
  for (const name of ["Harbour shop", "Orchard"]) {
    const root = mkdtempSync(join(tmpdir(), "day-counts-fictional-"));
    roots.push(root);
    const { id } = await send<{ id: string }>(request, "post", `${server.url}/api/projects`, { name, rootPath: root });
    await send(request, "patch", `${server.url}/api/projects/${id}`, { status: "tracked" });
    projects.push({ id, root });
  }
  const works: Work[] = [];
  const add = async (index: number, project: number, daysAgo: number, status: string, voided: boolean) => {
    const date = dayBefore(TODAY, daysAgo);
    const { session } = await send<{ session: { id: string } }>(request, "post", `${server.url}/api/work/finalize`, {
      projectRoot: projects[project]!.root,
      idempotencyKey: `work-${index}`,
      title: `Work ${index}`,
      summary: "Fictional work.",
      completedAt: new Date(`${date}T09:00:00`).toISOString(),
      changedFiles: [],
      verification: { status },
    });
    if (voided)
      await send(request, "patch", `${server.url}/api/sessions/${session.id}/void`, { voided: true, reason: "Twice" });
    const state = voided ? "voided" : status === "in_progress" ? "in_progress" : "finished";
    works.push({ project: projects[project]!.id, date, state });
  };
  // Today has one of each, so no seed leaves a case out; the rest falls where it falls, this week more than before.
  await add(0, 0, 0, "passed", false);
  await add(1, 0, 0, "in_progress", false);
  await add(2, 1, 0, "in_progress", false);
  await add(3, 1, 0, "passed", true);
  for (let index = 4; index < 54; index += 1)
    await add(index, pick(2), pick(index % 2 ? 7 : WEEKS * 7), STATUSES[pick(4)]!, pick(5) === 0);
  return works;
}

const listed = (works: readonly Work[], date: string) =>
  works.filter((work) => work.date === date && work.state !== "voided").length;
const finished = (works: readonly Work[], date: string) =>
  works.filter((work) => work.date === date && work.state === "finished").length;

/** The count a day's button says after its date; none until the days are read. */
async function saidBy(page: Page, place: string, date: string): Promise<number | undefined> {
  const count = /：(\d+) /u.exec((await page.locator(`${place} [data-date="${date}"]`).getAttribute("title")) ?? "");
  return count ? Number(count[1]) : undefined;
}

async function completedInReport(page: Page, count: number): Promise<void> {
  await expect(page.getByRole("heading", { name: tt("reports.completedTitle", { count }), exact: true })).toBeVisible();
}

/** Random works and the days to look at: this week, and some before it. */
async function open(page: Page, request: APIRequestContext) {
  const seed = Number(process.env.DAY_COUNTS_SEED) || (Date.now() % 1_000_000) + 1;
  test.info().annotations.push({ type: "seed", description: String(seed) });
  const works = await fill(request, seed);
  const earlier = [...new Set(works.map((work) => work.date))].filter((date) => !WEEK.includes(date)).slice(0, 3);
  const scopes = ["", ...new Set(works.map((work) => work.project))].map((project) => ({
    project,
    own: works.filter((work) => !project || work.project === project),
  }));
  await page.clock.setFixedTime(new Date(`${TODAY}T20:00:00`));
  return { works, scopes, days: [TODAY, ...earlier] };
}

test("the history's week says what each day's list holds, for the project it is on", async ({ page, request }) => {
  const { scopes } = await open(page, request);
  for (const { project, own } of scopes) {
    await page.goto(`${server.url}/sessions${project ? `?project=${project}` : ""}`);
    for (const date of WEEK) {
      const count = listed(own, date);
      await expect.poll(() => saidBy(page, ".today-week", date), `${date} ${project}`).toBe(count);
      if (count === 0) continue;
      await page.locator(`.today-week [data-date="${date}"]`).click();
      await expect(page.getByText(tt("ui.listTotal", { count }), { exact: true })).toBeVisible();
    }
  }
});

test("the Today page's week says what each day's report counts", async ({ page, request }) => {
  const { works } = await open(page, request);
  for (const date of WEEK) {
    await page.goto(`${server.url}/dashboard`);
    const count = finished(works, date);
    await expect.poll(() => saidBy(page, ".today-week", date), date).toBe(count);
    if (count === 0) continue;
    await page.locator(`.today-week [data-date="${date}"]`).click();
    await completedInReport(page, count);
  }
  await page.goto(`${server.url}/dashboard`);
  // The overview reads the six latest works, so a full read may list fewer than the day finished, never another kind.
  const done = page.getByRole("list", { name: tt("dashboard.completedTodayList") });
  await expect(done.or(page.getByText(tt("dashboard.completedTodayPartial", { count: 6 }))).first()).toBeVisible();
  for (const title of ["Work 1", "Work 2", "Work 3"])
    await expect(done.getByText(title, { exact: true })).toHaveCount(0);
});

test("the overview's year and eight weeks say what their reports count", async ({ page, request }) => {
  const { works, days } = await open(page, request);
  const totals = Array.from({ length: WEEKS }, (_, index) =>
    WEEK.reduce((sum, date) => sum + finished(works, dayBefore(date, (WEEKS - 1 - index) * 7)), 0),
  );
  await page.goto(`${server.url}/dashboard`);
  await openOverview(page);
  const values = totals.join(tt("session.comma"));
  await expect(page.getByRole("img", { name: tt("dashboard.sessionsCompletedPerWeek", { values }) })).toBeVisible();
  for (const date of days) expect(await saidBy(page, ".activity", date), date).toBe(finished(works, date));
  await page.locator(`.activity [data-date="${TODAY}"]`).click();
  await completedInReport(page, finished(works, TODAY));
  for (const [index, count] of totals.entries()) {
    if (count === 0) continue;
    await page.goto(`${server.url}/reports/overview?period=week&date=${dayBefore(TODAY, (WEEKS - 1 - index) * 7)}`);
    await completedInReport(page, count);
  }
});

test("a report's year says what each day's report counts, for the report's project", async ({ page, request }) => {
  const { scopes, days } = await open(page, request);
  for (const { project, own } of scopes) {
    for (const date of days.filter((day) => finished(own, day) > 0)) {
      await page.goto(`${server.url}/reports/trend?period=week&date=${TODAY}${project ? `&project=${project}` : ""}`);
      await expect.poll(() => saidBy(page, ".activity", date), `${date} ${project}`).toBe(finished(own, date));
      await page.locator(`.activity [data-date="${date}"]`).click();
      await expect(page).toHaveURL(new RegExp(`date=${date}`));
      await page.goto(page.url().replace("/reports/trend", "/reports/overview"));
      await completedInReport(page, finished(own, date));
    }
  }
});

test("the week of the history says when its numbers leave the list's other filters out", async ({ page, request }) => {
  await fill(request, 7);
  await page.clock.setFixedTime(new Date(`${TODAY}T20:00:00`));
  const day = page.locator(`.today-week [data-date="${TODAY}"]`);
  const note = tt("dashboard.weekDayUnfiltered", { label: "" });
  await page.goto(`${server.url}/sessions`);
  await expect.poll(() => saidBy(page, ".today-week", TODAY)).toBeGreaterThan(0);
  await expect(day).not.toHaveAttribute("aria-label", new RegExp(`${note}$`, "u"));
  for (const filter of ["verification=passed", "agent=fictional-agent", "q=Work", "voided=include"]) {
    await page.goto(`${server.url}/sessions?${filter}`);
    await expect(day, filter).toHaveAttribute("aria-label", new RegExp(`${note}$`, "u"));
  }
});
