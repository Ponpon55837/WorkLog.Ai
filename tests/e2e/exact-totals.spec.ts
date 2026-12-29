import { DatabaseSync } from "node:sqlite";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import type {
  AttentionItem,
  AttentionPage,
  PutAwayRecord,
  WaitingKnowledgeResult,
} from "../../packages/core/src/index.js";
import { textIn, tt } from "./helpers/i18n.js";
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
  await expect(heading).toContainText(tt("knowledge.putAwayOfThese", { count: 1 }));
  // The reader still steps through the record that is put away.
  await expect(page.getByText(tt("attention.position", { index: 1, total: listed }), { exact: true })).toBeVisible();
});

/** Answers a reminder from outside the page. */
async function answerReminder(request: APIRequestContext, item: AttentionItem, action: "hide" | "snooze" | "restore") {
  const { projectId, kind, sourceId, sourceRevision, preference } = item;
  const choice = { projectId, kind, sourceId, sourceRevision, expectedRevision: preference!.revision, action };
  const saved = await request.patch(`${server.url}/api/attention/preferences`, {
    headers: { origin: server.url },
    data: choice,
  });
  expect(saved.ok()).toBe(true);
}

async function remindersOf(request: APIRequestContext, query: string): Promise<AttentionItem[]> {
  const read = await request.get(`${server.url}/api/attention?projectId=${projectId}&${query}&limit=50`);
  return ((await read.json()) as AttentionPage).items.flatMap((entry) => ("preview" in entry ? [] : [entry]));
}

/** The rows marked as put away are those the server says, each heading counts its own, and nothing else is marked. */
async function expectMarked(page: Page, request: APIRequestContext, counts: { decisions: number; stale: number }) {
  const answer = (await (await request.get(`${server.url}/api/knowledge/waiting`)).json()) as WaitingKnowledgeResult;
  if (answer.outcome !== "waiting_knowledge") throw new Error("Expected the counts.");
  const lists = [
    { testid: "agent-decision-review", key: "decision", away: answer.decisions.putAway, count: counts.decisions },
    { testid: "knowledge-stale", key: "stale", away: answer.stale!.putAway, count: counts.stale },
  ];
  for (const { testid, key, away, count } of lists) {
    const section = page.getByTestId(testid);
    const marked = section.locator("[data-pending-key]").filter({ has: page.getByTestId("pending-put-away") });
    const said = section.locator(".pending__away");
    await expect(marked).toHaveCount(count);
    if (count === 0) await expect(said).toHaveCount(0);
    else await expect(said).toHaveText(tt("knowledge.putAwayOfThese", { count }));
    const expected = away.map(({ id, state }: PutAwayRecord) => `${key}:${id} ${tt(`status.${state}`)}`);
    const shown = await marked.evaluateAll((rows) =>
      rows.map((row) => {
        const mark = row.querySelector("[data-testid='pending-put-away']")!;
        return `${row.getAttribute("data-pending-key")} ${mark.textContent!.trim()}`;
      }),
    );
    expect(shown.sort()).toEqual(expected.sort());
  }
}

test("every row put away is marked and counted in its heading, wherever it was answered", async ({ page, request }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  for (const item of await remindersOf(request, "view=suppressed")) await answerReminder(request, item, "restore");
  await open(page, "/knowledge/decisions");
  await expect(page.locator("[data-pending-key^='decision:']").first()).toBeVisible();
  await expectMarked(page, request, { decisions: 0, stale: 0 });

  // Answered elsewhere: the open page follows.
  const [first, second] = await remindersOf(request, "kind=decision");
  const [stale] = await remindersOf(request, "kind=knowledge");
  await answerReminder(request, first!, "snooze");
  await answerReminder(request, second!, "hide");
  await answerReminder(request, stale!, "hide");
  await expectMarked(page, request, { decisions: 2, stale: 1 });

  for (const locale of ["zh-TW", "en-US"] as const) {
    for (const width of [1440, 390]) {
      await page.setViewportSize({ width, height: 900 });
      await page.evaluate((chosen) => localStorage.setItem("work-intelligence:locale", chosen), locale);
      await page.reload();
      const heading = page.getByTestId("agent-decision-review").locator(".pending__away");
      await expect(heading).toHaveText(textIn(locale, "knowledge.putAwayOfThese", { count: 2 }));
      const [marks, heights, titles] = await Promise.all([
        page
          .getByTestId("pending-put-away")
          .evaluateAll((all) => all.map((mark) => mark.scrollWidth - mark.clientWidth)),
        page.locator("[data-pending-key^='decision:']").evaluateAll((rows) => rows.map((row) => row.clientHeight)),
        page
          .locator("[data-pending-key] .ui-box-row__title")
          .evaluateAll((all) => all.map((title) => title.clientWidth)),
      ]);
      expect(marks, `${locale} ${width}`).toEqual([0, 0, 0]);
      expect(new Set(heights).size, `${locale} ${width}`).toBe(1);
      expect(Math.min(...titles), `${locale} ${width}`).toBeGreaterThan(140);
      expect(await heading.evaluate((said) => said.getClientRects().length), `${locale} ${width}`).toBe(1);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0);
    }
  }
  await page.evaluate(() => localStorage.setItem("work-intelligence:locale", "zh-TW"));
  await page.setViewportSize({ width: 1440, height: 900 });

  // The snooze ends without a write by anyone but the clock; the page is read again.
  const db = new DatabaseSync(server.database);
  db.prepare(
    "UPDATE attention_preferences SET snoozed_until = '2020-01-01T00:00:00.000Z' WHERE state = 'snoozed'",
  ).run();
  db.close();
  await page.reload();
  await expectMarked(page, request, { decisions: 1, stale: 1 });

  for (const item of await remindersOf(request, "view=suppressed")) await answerReminder(request, item, "restore");
  await expectMarked(page, request, { decisions: 0, stale: 0 });
});
