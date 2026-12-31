import { expect, test, type Page } from "@playwright/test";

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
  let waiting = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (request.method() !== "GET" || !url.pathname.startsWith("/api/")) return;
    url.searchParams.sort();
    asked.push(`${url.pathname}?${url.searchParams.toString()}`);
    waiting += 1;
    void request.response().finally(() => (waiting -= 1));
  });

  await page.goto(path);
  await expect(page.locator("main h1, main h2").first()).toBeVisible();
  await expect.poll(() => asked.length > 0 && waiting === 0).toBe(true);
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
