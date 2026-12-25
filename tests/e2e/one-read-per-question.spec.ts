import { expect, test } from "@playwright/test";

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

for (const path of pages) {
  test(`opening ${path} asks the server each question once`, async ({ page }) => {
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

    expect(asked.filter((question, index) => asked.indexOf(question) !== index)).toEqual([]);
  });
}
