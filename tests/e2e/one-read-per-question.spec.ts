import { expect, test, type Page, type Request } from "@playwright/test";

const pages = [
  "/dashboard",
  "/sessions",
  "/sessions/outstanding",
  "/reports",
  "/reports/ai",
  "/knowledge",
  "/knowledge/candidates",
  "/knowledge/pages",
  "/graph",
  "/graph/timeline",
  "/graph/hotspots",
  "/projects",
  "/projects/backup",
  "/projects/deletion-audit",
  "/projects/import-export",
  "/system-status",
  "/usage",
];

/**
 * Says whether the page has asked all it will: no request is open, scripts included, and none starts while the page
 * draws four frames. An answer leads to the next question, and a script to the questions of its part of the page, so
 * none being open for a moment does not say so.
 */
function watchRequests(page: Page): () => Promise<boolean> {
  const open = new Set<Request>();
  let started = 0;
  page.on("request", (request) => {
    started += 1;
    open.add(request);
  });
  page.on("requestfinished", (request) => open.delete(request));
  page.on("requestfailed", (request) => open.delete(request));
  return async () => {
    const before = started;
    if (open.size > 0) return false;
    await page.evaluate(async () => {
      for (let frame = 0; frame < 4; frame += 1) await new Promise((drawn) => requestAnimationFrame(drawn));
    });
    return open.size === 0 && started === before;
  };
}

/** Opens a page and gives every question it asked the server, once all are answered. */
async function questionsOf(page: Page, path: string): Promise<string[]> {
  // Other tests write to the same database, and a change makes a page rightly ask again. A refused stream would count
  // as a lost connection, so this one opens and stays silent.
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      close(): void {}
    } as unknown as typeof EventSource;
  });
  const asked: string[] = [];
  const settled = watchRequests(page);
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET" || !url.pathname.startsWith("/api/")) return;
    url.searchParams.sort();
    asked.push(`${url.pathname}?${url.searchParams.toString()}`);
  });

  await page.goto(path);
  await expect(page.locator("main h1, main h2").first()).toBeVisible();
  await expect.poll(settled).toBe(true);
  return asked;
}

for (const path of pages) {
  test(`opening ${path} asks the server each question once`, async ({ page }) => {
    const asked = await questionsOf(page, path);

    expect(asked.filter((question, index) => asked.indexOf(question) !== index)).toEqual([]);
  });
}

// Each count stands on a tab of its own page, so no other page has a use for it.
const openItems = "/api/outstanding-items?page=1&pageSize=1&status=pending";
const waitingKnowledge = "/api/knowledge/waiting?";
for (const [path, counts] of [
  ["/dashboard", []],
  ["/sessions", [openItems]],
  ["/knowledge/list", [waitingKnowledge]],
] as const) {
  test(`opening ${path} counts what waits only where it is shown`, async ({ page }) => {
    const asked = await questionsOf(page, path);

    expect(asked.filter((question) => question === openItems || question === waitingKnowledge)).toEqual(counts);
  });
}
