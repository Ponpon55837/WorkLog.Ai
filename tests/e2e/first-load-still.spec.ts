import { expect, test, type Page, type Route } from "@playwright/test";
import { seedLongHistory } from "./helpers/long-history.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

let server: OwnServer;
const newest = { session: "", knowledge: "" };

const PAGES = [
  "/dashboard",
  "/sessions",
  "/sessions/outstanding",
  "/knowledge/list",
  "/knowledge/pages",
  "/knowledge/decisions",
  "/knowledge/decisions?review=agent",
  "/graph",
  "/graph/timeline?project=all",
  "/graph/hotspots",
  "/reports",
  "/projects",
  "/projects/backup",
  "/projects/deletion-audit",
  "/system-status",
  "/usage",
  // An opened record is the whole page on a phone.
  "/sessions?session=:session",
  "/knowledge/list?knowledge=:knowledge",
];

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startOwnServer("first-load-still");
  seedLongHistory(server.database);
  const first = async (list: string) => {
    const answer = (await (await fetch(`${server.url}/api/${list}?page=1&pageSize=1`)).json()) as {
      items: { id: string }[];
    };
    return answer.items[0]!.id;
  };
  newest.session = await first("sessions");
  newest.knowledge = await first("knowledge");
});
test.afterAll(() => server?.stop());

/** Everything that can be pressed and has moved since it was first seen, by the words on it. */
function moved(page: Page): Promise<string[]> {
  return page.evaluate(async () => {
    const frame = () => new Promise((resolve) => requestAnimationFrame(resolve));
    await frame();
    await frame();
    const store = window as unknown as { seenAt?: Map<Element, DOMRect> };
    const seenAt = (store.seenAt ??= new Map());
    const found: string[] = [];
    for (const element of document.querySelectorAll("button, a[href], input, select, summary, [role='tab']")) {
      if (!element.checkVisibility({ visibilityProperty: true, opacityProperty: true })) continue;
      const now = element.getBoundingClientRect();
      if (now.width === 0) continue;
      const before = seenAt.get(element);
      const [right, down] = before ? [now.left - before.left, now.top - before.top].map(Math.round) : [0, 0];
      if (Math.abs(right!) > 1 || Math.abs(down!) > 1) {
        const words = (element.getAttribute("aria-label") ?? element.textContent ?? "").trim().slice(0, 40);
        found.push(`${words}: ${right} right, ${down} down`);
      }
      seenAt.set(element, now);
    }
    return found;
  });
}

/** Loads the page with every answer held, and lets them go one at a time, looking after each. */
async function loadAnswerByAnswer(page: Page, path: string, order: "oldest" | "newest"): Promise<string[]> {
  const held: Route[] = [];
  // What is held is let go after some seconds (`held-controls`), which on a slow machine would pass while answers wait.
  await page.addInitScript(() =>
    document.addEventListener("DOMContentLoaded", () =>
      document.head.append(
        Object.assign(document.createElement("style"), {
          textContent: '[data-held="true"] { animation: none !important; }',
        }),
      ),
    ),
  );
  await page.route(
    (url) => url.pathname.startsWith("/api/") && url.pathname !== "/api/events",
    (route) => void held.push(route),
  );
  await page.goto(server.url + path.replace(/:(session|knowledge)/, (_, kind: keyof typeof newest) => newest[kind]));
  const found: string[] = [];
  for (let quiet = 0; quiet < 3;) {
    const route = order === "oldest" ? held.shift() : held.pop();
    if (!route) {
      quiet += 1;
      await page.waitForTimeout(100);
    } else {
      quiet = 0;
      const url = new URL(route.request().url());
      const answer = route
        .request()
        .response()
        .catch(() => null);
      await route.continue().catch(() => undefined);
      await (await answer)?.finished();
      await page.waitForTimeout(50);
      for (const what of await moved(page)) found.push(`after ${url.pathname}: ${what}`);
    }
  }
  for (const what of await moved(page)) found.push(`at the end: ${what}`);
  return found;
}

test.describe("first load", () => {
  // Tall, so that what usually takes scrolling to reach is looked at too.
  for (const [width, height] of [
    [1440, 2000],
    [390, 2000],
  ] as const) {
    for (const path of PAGES) {
      test(`nothing that can be pressed moves on ${path} at ${width}`, async ({ browser }) => {
        test.setTimeout(60_000);
        await Promise.all(
          (["oldest", "newest"] as const).map(async (order) => {
            // A window each: the second tab of one window is drawn once a second.
            const context = await browser.newContext({ viewport: { width, height } });
            expect
              .soft(await loadAnswerByAnswer(await context.newPage(), path, order), `${order} answer first`)
              .toEqual([]);
            await context.close();
          }),
        );
      });
    }
  }
});
