import { expect, test, type Locator, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

const FRAMES = 10;
/** Words after a project's name: none is lower than the 128px estimate, many are higher. */
const SIZES: Record<string, readonly number[]> = { lower: [0], higher: [16], mixed: [0, 16, 0, 24, 8] };
const COUNTS = [1, 100, 2_000];

type Sight = { row: string; offset: number; total: number };

function project(id: number, words: number) {
  const time = "2026-01-01T00:00:00.000Z";
  return {
    id: `fictional-${id}`,
    name: `Fictional ${id}${" orchard irrigation and pruning record".repeat(words)}`,
    rootPath: `/tmp/fictional/orchard-${id}`,
    repositoryUrl: null,
    status: "tracked",
    createdAt: time,
    updatedAt: time,
    lastIngestedAt: null,
    folderStatus: "present",
    gitSource: { state: "own", followWorktrees: false },
  };
}

function session(id: number) {
  const time = "2026-01-01T00:00:00.000Z";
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

/** Opens the project list with the given ids; `read` answers the next readings with others. */
async function openList(page: Page, ids: readonly number[], size: string) {
  let current = ids;
  const words = SIZES[size]!;
  // Left unanswered, so the only refresh is the one a test asks for.
  await page.route("**/api/events", () => undefined);
  await page.route(/\/api\/projects(\?.*)?$/, (route) =>
    route.fulfill({ json: current.map((id) => project(id, words[Math.abs(id) % words.length]!)) }),
  );
  await page.goto("/projects");
  const list = page.getByRole("list", { name: tt("projects.projectList") });
  await expect(list.getByRole("listitem").first()).toBeVisible();
  return {
    list,
    read: async (next: readonly number[]) => {
      current = next;
      const answered = page.waitForResponse(/\/api\/projects(\?.*)?$/);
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
          row: row?.querySelector("code")?.textContent ?? "nothing",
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
        const position = next.findIndex((id) => before.row.endsWith(`orchard-${id}`)) + 1;
        await expect(list.locator(`[aria-posinset="${position}"]`)).toContainText(before.row);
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
  await expect(list.locator('[aria-posinset="1"]')).toContainText("orchard--1");
  for (const sight of await watchFrames(list)) {
    expect(sight).toMatchObject({ row: "/tmp/fictional/orchard--1", offset: 0 });
  }
  const before = (await watchFrames(list, 5)).at(-1)!;
  await read([-2, -1, ...ids]);
  await expect(list.locator('[aria-setsize="102"]').first()).toBeVisible();
  for (const sight of await watchFrames(list)) expectSameSight(sight, before);
});

test("a wheel turned up into rows never drawn moves the list by just that much @cross-browser", async ({ page }) => {
  const { list } = await openList(page, range(100), "mixed");
  await watchFrames(list, 9_000);
  await list.hover();
  for (let turn = 0; turn < 8; turn += 1) {
    const { row } = (await watchFrames(list)).at(-1)!;
    const rowTop = async () => (await list.getByRole("listitem").filter({ hasText: row }).boundingBox())!.y;
    const before = await rowTop();
    await page.mouse.wheel(0, -200);
    await expect.poll(async () => Math.abs((await rowTop()) - before - 200), `turn ${turn}`).toBeLessThanOrEqual(2);
  }
});

test("a click lands on the button it started on when the list is read again in between @cross-browser", async ({
  page,
}) => {
  const ids = range(100);
  const { list, read } = await openList(page, ids, "mixed");
  await watchFrames(list, 1_500);
  const source = await list.evaluate((element) => {
    const top = element.getBoundingClientRect().top;
    const inView = [...element.querySelectorAll<HTMLElement>("[data-git-source]")].find(
      (button) => button.getBoundingClientRect().top > top + 60,
    );
    return inView!.dataset.gitSource!;
  });
  const box = (await list.locator(`[data-git-source="${source}"]`).boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await read([-2, -1, ...ids]);
  await watchFrames(list);
  await page.mouse.up();
  await expect(page.getByRole("dialog")).toContainText(`${source.replace("fictional-", "Fictional ")} `);
});

test("focus stays on its row when the list is read again @cross-browser", async ({ page }) => {
  const ids = range(100);
  const { list, read } = await openList(page, ids, "mixed");
  await watchFrames(list, 1_500);
  const button = list.locator("[data-git-source]").nth(5);
  const source = await button.getAttribute("data-git-source");
  await button.evaluate((element: HTMLElement) => element.focus({ preventScroll: true }));
  for (const next of [[-1, ...ids], ids.slice(1)]) {
    await read(next);
    await watchFrames(list);
    await expect(list.locator(`[data-git-source="${source}"]`)).toBeFocused();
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
    const response = await route.fetch();
    const filtered = new URL(route.request().url()).searchParams.has("q");
    if (filtered) await answered;
    const items = range(60)
      .filter((id) => !filtered || id % 2 === 1)
      .map((id) => session(id));
    await route.fulfill({ json: { ...(await response.json()), items } });
  });
  await page.goto("/sessions");
  const list = page.getByRole("list", { name: tt("sessions.workHistoryList") });
  await expect(list.locator('[aria-setsize="60"]').first()).toBeVisible();
  await list.evaluate((element) => (element.scrollTop = 800));
  await expect(list.locator('[aria-posinset="1"]')).toHaveCount(0);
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
  const button = list.locator("[data-git-source]").first();
  await button.click();
  await expect(page.getByRole("dialog")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(button).toBeFocused();
});
