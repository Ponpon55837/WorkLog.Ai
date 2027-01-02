import { expect, test, type Locator, type Page, type Route } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

const FRAMES = 10;
/** How many rows share a day: a row that starts one also holds its heading, the others are as high as estimated. */
const SIZES: Record<string, number> = { "as estimated": Infinity, higher: 1, mixed: 3 };
/** The last is as long as a list gets. */
const COUNTS = [1, 100, 500];
const LONGEST = "/sessions?rows=500";

type Sight = { row: string; offset: number; total: number };

function session(id: number, daysBack = 0) {
  const time = new Date(Date.UTC(2026, 0, 1 - daysBack)).toISOString();
  return {
    id: `fictional-${id}`,
    projectId: "fictional-orchard",
    projectName: "Fictional orchard",
    idempotencyKey: `fictional-${id}`,
    title: `Fictional orchard work ${id}`,
    summary: "Pruning record.",
    status: "finalized",
    executionStatus: "completed",
    completedAt: time,
    createdAt: time,
    updatedAt: time,
    changedFiles: [],
    changedFilesProvenance: [],
    changedFileChanges: [],
  };
}

function range(count: number, first = 0): number[] {
  return Array.from({ length: count }, (_, index) => first + index);
}

/** Answers one page of the Session list as if it held `items`. */
async function answerPage(route: Route, items: readonly ReturnType<typeof session>[]): Promise<void> {
  const asked = new URL(route.request().url()).searchParams;
  const page = Number(asked.get("page"));
  const pageSize = Number(asked.get("pageSize"));
  const response = await route.fetch();
  const body = (await response.json()) as { pageInfo: object };
  const from = (page - 1) * pageSize;
  const totalPages = Math.max(1, Math.ceil(items.length / pageSize));
  const pageInfo = { ...body.pageInfo, page, pageSize, total: items.length, totalPages };
  await route.fulfill({ json: { ...body, items: items.slice(from, from + pageSize), pageInfo } });
}

/** Opens the Session list at its longest with the given ids; `read` answers the next readings with others. */
async function openList(page: Page, ids: readonly number[], size: string) {
  let current = ids;
  const perDay = SIZES[size]!;
  // Left unanswered, so the only refresh is the one a test asks for.
  await page.route("**/api/events", () => undefined);
  await page.route(/\/api\/sessions\?/, async (route) => {
    await answerPage(
      route,
      current.map((id) => session(id, Math.floor(Math.abs(id) / perDay))),
    );
  });
  await page.goto(LONGEST);
  const list = page.getByRole("list", { name: tt("sessions.workHistoryList") });
  await expect(list.locator(`[aria-setsize="${ids.length}"]`).first()).toBeVisible();
  return {
    list,
    read: async (next: readonly number[]) => {
      current = next;
      const pages = range(Math.ceil(next.length / 100), 1);
      const answered = Promise.all(
        pages.map((at) =>
          page.waitForResponse((answer) => {
            const { pathname, searchParams } = new URL(answer.url());
            return pathname === "/api/sessions" && searchParams.get("page") === String(at);
          }),
        ),
      );
      await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
      await answered;
    },
  };
}

/** The first row in view as each of the next frames was painted. */
async function watchFrames(list: Locator, scrollTo?: number): Promise<Sight[]> {
  return await list.evaluate(
    async (element, { target, count }) => {
      if (target !== undefined) element.scrollTop = target;
      const { port1, port2 } = new MessageChannel();
      // A task queued by a frame runs once that frame is painted; the frame's own callback runs before its layout.
      const frame = () =>
        new Promise((resolve) => {
          port1.onmessage = resolve;
          requestAnimationFrame(() => port2.postMessage(0));
        });
      const seen = [];
      for (let index = 0; index < count; index += 1) {
        await frame();
        const top = element.getBoundingClientRect().top;
        const row = [...element.querySelectorAll("[role=listitem]")].find(
          (item) => item.getBoundingClientRect().bottom > top + 0.5,
        );
        seen.push({
          row: row?.querySelector<HTMLElement>("[data-session-id]")?.dataset.sessionId ?? "nothing",
          offset: row ? row.getBoundingClientRect().top - top : 0,
          total: element.scrollHeight,
        });
      }
      return seen;
    },
    { target: scrollTo, count: FRAMES },
  );
}

function expectSameSight(seen: Sight, expected: Sight): void {
  expect(seen.row).toBe(expected.row);
  expect(Math.abs(seen.offset - expected.offset)).toBeLessThanOrEqual(1);
}

for (const reducedMotion of ["reduce", "no-preference"] as const) {
  test.describe(`motion ${reducedMotion}`, () => {
    test.use({ contextOptions: { reducedMotion } });

    for (const size of Object.keys(SIZES)) {
      test(`a list nobody touches stays where it was scrolled to, rows ${size} @cross-browser`, async ({ page }) => {
        for (const count of COUNTS) {
          const { list } = await openList(page, range(count), size);
          // Down in steps, a jump past what was ever drawn, the end, and back up.
          for (const target of [204, 604, 1_204, 9_000, 1e9, 5_000, 700, 0]) {
            const seen = await watchFrames(list, target);
            const last = seen.at(-1)!;
            for (const sight of seen) expectSameSight(sight, last);
            expect(new Set(seen.slice(2).map((sight) => sight.total)).size, `total height at ${target}`).toBe(1);
          }
        }
      });
    }

    for (const size of Object.keys(SIZES)) {
      test(`small steps up into rows never drawn move the list by just that much, rows ${size} @cross-browser`, async ({
        page,
      }) => {
        const { list } = await openList(page, range(100), size);
        await watchFrames(list, 9_000);
        for (let step = 0; step < 20; step += 1) {
          const moved = await list.evaluate(async (element) => {
            const row = [...element.querySelectorAll("[role=listitem]")].find(
              (item) => item.getBoundingClientRect().bottom > element.getBoundingClientRect().top + 0.5,
            )!;
            const before = row.getBoundingClientRect().top;
            element.scrollTop -= 60;
            for (let frame = 0; frame < 4; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
            return row.getBoundingClientRect().top - before;
          });
          expect(Math.abs(moved - 60), `step ${step} moved ${moved}`).toBeLessThanOrEqual(1);
        }
      });
    }

    test("the first row in view stays in place when the list is read again @cross-browser", async ({ page }) => {
      const ids = range(100);
      const { list, read } = await openList(page, ids, "mixed");
      for (const next of [[-1, ...ids], ids.slice(1), [70, ...range(70), ...range(29, 71)], ids]) {
        const before = (await watchFrames(list, 1_500)).at(-1)!;
        await read(next);
        for (const sight of await watchFrames(list)) expectSameSight(sight, before);
        const position = next.findIndex((id) => before.row === `fictional-${id}`) + 1;
        await expect(list.locator(`[aria-posinset="${position}"] [data-session-id="${before.row}"]`)).toHaveCount(1);
      }
    });
  });
}

test("a new first row shows at the top, and stays out of view once the list is scrolled @cross-browser", async ({
  page,
}) => {
  const ids = range(100);
  const { list, read } = await openList(page, ids, "mixed");
  await watchFrames(list);
  await read([-1, ...ids]);
  await expect(list.locator('[aria-posinset="1"]')).toContainText("Fictional orchard work -1");
  for (const sight of await watchFrames(list)) {
    expect(sight).toMatchObject({ row: "fictional--1", offset: 0 });
  }
  const before = (await watchFrames(list, 5)).at(-1)!;
  await read([-2, -1, ...ids]);
  await expect(list.locator('[aria-setsize="102"]').first()).toBeVisible();
  for (const sight of await watchFrames(list)) expectSameSight(sight, before);
});

for (const { from, count, size, target } of [
  { from: "the middle", count: 300, size: "mixed", target: 9_000 },
  { from: "the end", count: 100, size: "as estimated", target: 1e9 },
]) {
  test(`a wheel turned up from ${from} into rows never drawn moves the list by just that much @cross-browser`, async ({
    page,
  }) => {
    const { list } = await openList(page, range(count), size);
    await watchFrames(list, target);
    await list.hover();
    for (let turn = 0; turn < 8; turn += 1) {
      const { row } = (await watchFrames(list)).at(-1)!;
      const rowTop = async () => (await list.locator(`[data-session-id="${row}"]`).boundingBox())!.y;
      const before = await rowTop();
      await page.mouse.wheel(0, -200);
      await expect.poll(async () => Math.abs((await rowTop()) - before - 200), `turn ${turn}`).toBeLessThanOrEqual(2);
    }
  });
}

test("a jump the browser animates over rows never drawn arrives at the top @cross-browser", async ({ page }) => {
  const { list } = await openList(page, range(100), "mixed");
  await watchFrames(list, 5_000);
  await list.focus();
  await page.keyboard.press("Home");
  await expect.poll(() => list.evaluate((element) => element.scrollTop)).toBe(0);
  for (const sight of await watchFrames(list)) expect(sight).toMatchObject({ row: "fictional-0", offset: 0 });
});

test("a click lands on the button it started on when the list is read again in between @cross-browser", async ({
  page,
}) => {
  const ids = range(100);
  const { list, read } = await openList(page, ids, "mixed");
  await watchFrames(list, 1_500);
  const pressed = await list.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const inView = [...element.querySelectorAll<HTMLElement>("[data-session-id]")].find(
      (row) => row.getBoundingClientRect().top > top + 60,
    );
    return inView!.dataset.sessionId!;
  });
  const box = (await list.locator(`[data-session-id="${pressed}"]`).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await read([-2, -1, ...ids]);
  await watchFrames(list);
  const opened = page.waitForRequest(/\/api\/sessions\/fictional-/);
  await page.mouse.up();
  expect(new URL((await opened).url()).pathname.split("/")[3]).toBe(pressed);
});

test("focus stays on its row when the list is read again @cross-browser", async ({ page }) => {
  const ids = range(100);
  const { list, read } = await openList(page, ids, "mixed");
  await watchFrames(list, 1_500);
  const row = list.locator("[data-session-id]").nth(5);
  const focused = await row.getAttribute("data-session-id");
  await row.getByRole("button").evaluate((element: HTMLElement) => element.focus({ preventScroll: true }));
  for (const next of [[-1, ...ids], ids.slice(1)]) {
    await read(next);
    await watchFrames(list);
    await expect(list.locator(`[data-session-id="${focused}"]`).getByRole("button")).toBeFocused();
  }
});

test("Tab and Shift+Tab reach every row in order, in view @cross-browser", async ({ page }) => {
  const { list } = await openList(page, range(100), "mixed");
  const focusedRow = () =>
    list.evaluate((element) => {
      const row = document.activeElement?.closest("[role=listitem]");
      if (!row) return { position: 0, inView: true };
      const focus = document.activeElement!.getBoundingClientRect();
      const box = element.getBoundingClientRect();
      const inView = focus.bottom > box.top && focus.top < box.bottom;
      return { position: Number(row.getAttribute("aria-posinset")), inView };
    });
  await list.focus();
  for (const [key, last] of [
    ["Tab", 25],
    ["Shift+Tab", 1],
  ] as const) {
    let { position } = await focusedRow();
    while (position !== last) {
      await page.keyboard.press(key);
      // At the edge of the drawn rows the focus moves once the next ones are drawn.
      await list.evaluate(() => new Promise((resolve) => requestAnimationFrame(resolve)));
      const now = await focusedRow();
      expect(Math.abs(now.position - position)).toBeLessThanOrEqual(1);
      expect(now.inView, `row ${now.position}`).toBe(true);
      position = now.position;
    }
  }
});

/** Opens the Session list; a search answers with every other row, once `answer` lets it. */
async function openSessions(page: Page) {
  let answer = () => {};
  const answered = new Promise<void>((resolve) => (answer = resolve));
  await page.route("**/api/events", () => undefined);
  await page.route(/\/api\/sessions\?/, async (route) => {
    const filtered = new URL(route.request().url()).searchParams.has("q");
    if (filtered) await answered;
    const items = range(60)
      .filter((id) => !filtered || id % 2 === 1)
      .map((id) => session(id));
    await answerPage(route, items);
  });
  await page.goto(LONGEST);
  const list = page.getByRole("list", { name: tt("sessions.workHistoryList") });
  await expect(list.locator('[aria-setsize="60"]').first()).toBeVisible();
  await list.evaluate((element) => (element.scrollTop = 800));
  await expect(list.locator('[aria-posinset="1"]')).toHaveCount(0);
  await page.getByRole("button", { name: tt("sessions.moreFilters") }).click();
  const search = page.getByRole("searchbox", { name: tt("sessions.searchWorkHistory") });
  return { list, search, answer };
}

test("another filter starts at the top, even when it holds the rows in view @cross-browser", async ({ page }) => {
  const { list, search, answer } = await openSessions(page);
  answer();
  await search.fill("orchard");
  await expect(list.locator('[aria-setsize="30"]').first()).toBeVisible();
  await expect(list).toHaveJSProperty("scrollTop", 0);
});

test("another filter goes to the top before its answer, and a scroll until then is kept @cross-browser", async ({
  page,
}) => {
  const { list, search, answer } = await openSessions(page);
  await search.fill("orchard");
  await expect(list).toHaveJSProperty("scrollTop", 0);
  await expect(list.locator('[aria-setsize="60"]').first()).toBeVisible();
  // Rows never drawn before, so their heights come in now.
  const seen = await list.evaluate(async (element) => {
    element.scrollTop = 2_000;
    for (let frame = 0; frame < 20; frame += 1) await new Promise((resolve) => requestAnimationFrame(resolve));
    return element.scrollTop;
  });
  expect(seen).toBeGreaterThan(1_000);
  answer();
  await expect(list.locator('[aria-setsize="30"]').first()).toBeVisible();
  expect(await list.evaluate((element) => element.scrollTop)).toBeGreaterThan(500);
});

test("with reduced motion a changed size is drawn at once, and a dialog still opens and closes @cross-browser", async ({
  page,
}) => {
  const { list } = await openList(page, range(100), "mixed");
  const heights = await list.evaluate((element) => {
    const spacer = element.querySelector<HTMLElement>(".virtual-list-spacer")!;
    return [500, 40, 0].map((height) => {
      spacer.style.height = `${height}px`;
      return spacer.getBoundingClientRect().height;
    });
  });
  expect(heights).toEqual([500, 40, 0]);
  await page.goto("/projects");
  const button = page.getByRole("button", { name: tt("common.addProject") }).first();
  await button.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toBeFocused();
});
