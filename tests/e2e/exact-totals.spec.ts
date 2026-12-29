import { DatabaseSync } from "node:sqlite";
import { expect, test, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";
import { seedLongHistory } from "./helpers/long-history.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

let server: OwnServer;
let projectId = "";

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startOwnServer("exact-totals");
  ({ projectId } = seedLongHistory(server.database));
});
test.afterAll(() => server?.stop());

/** One number from the tables: what the screen has to say. */
function counted(sql: string): number {
  const db = new DatabaseSync(server.database, { readOnly: true });
  try {
    return (db.prepare(sql).get() as { n: number }).n;
  } finally {
    db.close();
  }
}

const VISIBLE = "voided_at IS NULL AND project_id IN (SELECT id FROM projects WHERE status = 'tracked')";
const position = (page: Page) => page.getByTestId("reader-toolbar").first().locator(".reader-bar__position");
const open = (page: Page, path: string) => page.goto(`${server.url}${path}`);

test("the timeline says how many entries the period has, before and after more are loaded", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  expect(counted("SELECT COUNT(*) AS n FROM sessions WHERE title LIKE 'Cove check %'")).toBeGreaterThan(0);
  expect(counted(`SELECT COUNT(*) AS n FROM sessions WHERE title LIKE 'Cove check %' AND ${VISIBLE}`)).toBe(0);
  await open(page, "/graph/timeline?project=all");
  const total = counted(
    `SELECT (SELECT COUNT(*) FROM sessions WHERE ${VISIBLE}) + (SELECT COUNT(*) FROM knowledge) AS n`,
  );
  expect(total).toBeGreaterThan(600);
  await expect(position(page)).toHaveText(tt("attention.position", { index: 1, total }));
  await page.getByTestId("timeline-more").getByRole("button").click();
  await expect(page.getByTestId("timeline-more")).toHaveCount(0);
  await expect(position(page)).toHaveText(tt("attention.position", { index: 1, total }));
});

test("the threads say how many there are, and a long one how many Sessions it has", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await open(page, `/graph?project=${projectId}`);
  const rows = page.getByTestId("thread-list-row");
  const total = counted(
    `SELECT COUNT(*) AS n FROM sessions s WHERE ${VISIBLE.replaceAll("voided_at", "s.voided_at")}
       AND EXISTS (SELECT 1 FROM session_links WHERE relation = 'continues' AND related_session_id = s.id)
       AND NOT EXISTS (SELECT 1 FROM session_links WHERE relation = 'continues' AND session_id = s.id)`,
  );
  await expect(rows).toHaveCount(20);
  expect(total).toBeGreaterThan(20);
  await expect(position(page)).toHaveText(tt("attention.position", { index: 1, total }));
  await page
    .getByRole("button", { name: tt("threads.loadMore") })
    .first()
    .click();
  await expect(rows).toHaveCount(total);
  await expect(position(page)).toHaveText(tt("attention.position", { index: 1, total }));

  const members = counted(`SELECT COUNT(*) AS n FROM sessions WHERE ${VISIBLE} AND title LIKE 'Pier step %'`);
  expect(members).toBeGreaterThan(200);
  expect(members).toBeLessThan(counted("SELECT COUNT(*) AS n FROM sessions WHERE title LIKE 'Pier step %'"));
  const long = rows.filter({ hasText: "Pier step" });
  await expect(long).toContainText(tt("threads.sessions", { count: members }));
  await long.click();
  await expect(position(page)).toHaveText(tt("attention.position", { index: total, total }));
});

test("the navigation and the tab count the same waiting Knowledge, without what is put away", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const listed =
    counted("SELECT COUNT(*) AS n FROM session_decisions WHERE review_status = 'pending'") +
    counted("SELECT COUNT(*) AS n FROM knowledge_candidates WHERE status = 'proposed'") +
    counted("SELECT COUNT(*) AS n FROM knowledge WHERE title LIKE 'Fictional habit %'");
  expect(listed).toBe(10);
  const bothSay = async (total: number) => {
    await expect(page.getByTestId("nav-knowledge")).toHaveAttribute(
      "title",
      tt("layout.knowledgeCounted", { count: total }),
    );
    await expect(page.getByRole("tab", { name: tt("knowledge.pendingTab") })).toContainText(String(total));
  };
  const rows = page.locator("[data-pending-key^='decision:']");
  const heading = page.getByTestId("agent-decision-review").getByRole("heading").first();
  await open(page, "/knowledge/decisions");
  await bothSay(listed);
  await expect(rows.first()).toBeVisible();
  const decisions = await rows.count();
  await expect(page.locator(".pending__away")).toHaveCount(0);

  await rows.first().click();
  await page.getByRole("button", { name: tt("attention.snooze") }).click();
  await bothSay(listed - 1);
  await expect(rows).toHaveCount(decisions);
  await expect(heading).toContainText(tt("knowledge.alsoPutAway", { count: 1 }));
  // The reader still steps through the record that is put away.
  await expect(page.getByText(tt("attention.position", { index: 1, total: listed }), { exact: true })).toBeVisible();
});
