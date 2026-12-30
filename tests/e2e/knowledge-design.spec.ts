import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type APIRequestContext, type APIResponse, type Page } from "@playwright/test";
import { saveKnowledgePageAfterReading, withAgentStore } from "./helpers/agent-store.js";
import { filterSelect } from "./helpers/filter-select.js";
import { tt } from "./helpers/i18n.js";
import { TOOLS_INSET, toolsInset } from "./helpers/reader-edges.js";

const NAME_PREFIX = "Design fixture";
const PAGE_TITLE = "Fictional anchorage notes";

type Fixture = { id: string; root: string; decisions: string[] };

async function project(request: APIRequestContext, label: string): Promise<{ id: string; root: string }> {
  const root = mkdtempSync(join(tmpdir(), "knowledge-design-fictional-"));
  const created = await request.post("/api/projects", { data: { name: `${NAME_PREFIX} ${label}`, rootPath: root } });
  expect(created.ok()).toBeTruthy();
  const { id } = (await created.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  return { id, root };
}

async function finalize(
  request: APIRequestContext,
  root: string,
  key: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const response = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `knowledge-design-${root.slice(-6)}-${key}`,
      title: `Fictional work ${key}`,
      summary: `Fictional summary of ${key}.`,
      // Older than every other spec's Sessions, so these never reach the top of shared lists.
      completedAt: "2024-01-15T00:00:00.000Z",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed", summary: "Fictional browser verification." },
      ...extra,
    },
  });
  expect(response.ok(), await response.text()).toBeTruthy();
  return ((await response.json()) as { session: { id: string } }).session.id;
}

/** Each decision comes from its own work, so each has its own summary. */
async function seedDecisions(request: APIRequestContext, label: string, count: number): Promise<Fixture> {
  const { id, root } = await project(request, label);
  const decisions: string[] = [];
  for (let index = 1; index <= count; index += 1) {
    const text = `Fictional ${label} choice ${index}`;
    decisions.push(text);
    await finalize(request, root, `${label}-${index}`, {
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text, origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
      verification: {
        status: "passed",
        summary: "Fictional browser verification.",
        gaps: [`Fictional ${label} gap ${index}`],
      },
    });
  }
  return { id, root, decisions };
}

async function seedWaiting(request: APIRequestContext): Promise<Fixture> {
  const fixture = await seedDecisions(request, "Waiting", 2);
  withAgentStore((store) => {
    const recorded = store.recordKnowledge(
      {
        projectRoot: fixture.root,
        idempotencyKey: `knowledge-design-stale-${fixture.id}`,
        kind: "pattern",
        title: "Fictional stale habit",
        body: "Fictional habit about the pier.",
        appliesTo: ["docks/stale-*.md"],
      },
      "agent",
    );
    expect(recorded.outcome).toBe("knowledge_recorded");
    const requested = store.requestKnowledgeCandidates(fixture.root);
    if (requested.outcome !== "knowledge_candidate_request") throw new Error("Expected a candidate request.");
    const submitted = store.submitKnowledgeCandidates({
      requestId: requested.request.id,
      candidates: [
        {
          sourceSessionId: requested.request.sourceSessionIds[0]!,
          kind: "gotcha",
          title: "Fictional candidate",
          body: "Fictional candidate body.",
          rationale: "Fixture.",
        },
      ],
    });
    expect(submitted.outcome).toBe("knowledge_candidates_submitted");
  });
  // A later change to a file the Knowledge applies to makes it possibly out of date.
  await finalize(request, fixture.root, "Waiting-change", {
    completedAt: new Date(Date.now() + 1000).toISOString(),
    changedFiles: ["docks/stale-one.md"],
  });
  return fixture;
}

function pageSections(sessionId: string, contentChars: number) {
  return ["Routine", "Extras"].map((heading) => ({
    heading,
    content: "a".repeat(contentChars / 2),
    sourceSessionIds: [sessionId],
  }));
}

async function seedNoticePage(request: APIRequestContext): Promise<{ id: string }> {
  const { id, root } = await project(request, "Notices");
  const sourceId = await finalize(request, root, "notice-source");
  withAgentStore((store) => {
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "anchorage", title: PAGE_TITLE, question: "Where?" });
    const saved = saveKnowledgePageAfterReading(store, {
      projectRoot: root,
      slug: "anchorage",
      idempotencyKey: `knowledge-design-page-${id}`,
      sections: pageSections(sourceId, 7_500),
    });
    expect(saved).toMatchObject({ outcome: "knowledge_page_saved" });
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "anchorage" });
    store.setSessionVoid({ sessionId: sourceId, voided: true, reason: "Fictional mistake." });
  });
  await finalize(request, root, "notice-later", { completedAt: new Date(Date.now() + 1000).toISOString() });
  return { id };
}

/** The app cancels the read of a record it left, which disposes the response a route still holds. */
function readBody(response: APIResponse): Promise<string> {
  return response.text().catch(() => "");
}

async function tabCount(page: Page): Promise<number> {
  const text = await page.locator("#knowledge-tab-decisions").innerText();
  return Number(/\d+/.exec(text)?.[0]);
}

function listedRows(page: Page) {
  return page.getByTestId("knowledge-pending").locator("li[data-pending-key]:not([data-pending-key^='ask-'])");
}

function decisionRow(page: Page, text: string) {
  return page.getByTestId("agent-decision-item").filter({ hasText: text });
}

async function expectCounts(page: Page, total: number): Promise<void> {
  await expect.poll(() => tabCount(page)).toBe(total);
  await expect(listedRows(page)).toHaveCount(total);
  await expect(page.getByText(tt("attention.position", { index: 1, total }))).toBeVisible();
}

test.describe("Knowledge design", () => {
  test.afterAll(() => {
    const databasePath = process.env.WORK_INTELLIGENCE_E2E_DB;
    if (!databasePath) return;
    const db = new DatabaseSync(databasePath, { timeout: 5_000 });
    db.exec("PRAGMA foreign_keys = ON");
    try {
      db.prepare("DELETE FROM projects WHERE name LIKE ?").run(`${NAME_PREFIX}%`);
    } finally {
      db.close();
    }
  });

  test("counts decisions, possibly stale Knowledge and candidates the same on the tab, list and reader", async ({
    page,
    request,
  }) => {
    const fixture = await seedWaiting(request);
    await page.goto(`/knowledge/decisions?project=${fixture.id}`);
    await decisionRow(page, fixture.decisions[0]!).getByRole("button").click();
    await expect(listedRows(page)).toHaveCount(4);
    await listedRows(page).first().getByRole("button").click();
    await expectCounts(page, 4);

    await page
      .getByTestId("agent-decision-reader")
      .getByRole("button", { name: tt("common.confirm") })
      .click();
    await expect(listedRows(page)).toHaveCount(3);
    await listedRows(page).first().getByRole("button").click();
    await expectCounts(page, 3);
  });

  test("numbers only the tab of what waits, and says in each list's title how much it holds", async ({
    page,
    request,
  }) => {
    const fixture = await seedWaiting(request);
    const read: string[] = [];
    page.on("request", (asked) => {
      const { pathname, searchParams } = new URL(asked.url());
      if (pathname === "/api/knowledge-pages") read.push("pages");
      // The list of stale Knowledge and the conventions are read in pages too, for the numbers on the screen.
      const ownList =
        searchParams.has("page") && !["possiblyStale", "convention"].some((other) => searchParams.has(other));
      if (pathname === "/api/knowledge" && ownList) read.push("entries");
    });
    await page.goto(`/knowledge/decisions?project=${fixture.id}`);
    await expect.poll(() => tabCount(page)).toBe(4);
    await expect(page.locator("#knowledge-tab-list")).toHaveText(tt("knowledge.entries"));
    await expect(page.locator("#knowledge-tab-pages")).toHaveText(tt("common.knowledgePages"));
    // Neither list is read for a tab that has no number.
    expect(read).toEqual([]);

    const title = page.getByTestId("knowledge-list-title");
    await page.locator("#knowledge-tab-pages").click();
    const pageRows = page.getByTestId("knowledge-page-row");
    await expect(pageRows).not.toHaveCount(0);
    const total = await pageRows.count();
    await expect(title).toContainText(tt("knowledge.listTotal", { total }));
    await filterSelect(page, tt("common.status")).selectOption("fresh");
    await expect(title).toContainText(tt("knowledge.listMatched", { matched: 0, total }));

    await page.locator("#knowledge-tab-list").click();
    // Other tests write to the same database, so the number to expect is asked for again on each try.
    const count = async (scope: string): Promise<number> =>
      (await (await request.get(`/api/knowledge?status=active&page=1&pageSize=1${scope}`)).json()).pageInfo.total;
    const matched = await count(`&projectId=${fixture.id}`);
    await expect(async () => {
      const text = tt("knowledge.listMatched", { matched, total: await count("") });
      await expect(title).toContainText(text, { timeout: 500 });
    }).toPass();
    await page.goto("/knowledge/list");
    await expect(async () => {
      const text = tt("knowledge.listTotal", { total: await count("") });
      await expect(title).toContainText(text, { timeout: 500 });
    }).toPass();
  });

  test("shows only the last chosen decision's work when switching fast", async ({ page, request }) => {
    const fixture = await seedDecisions(request, "Switching", 2);
    // No news of other tests' writes, which would have the page read again as this one ends.
    await page.route("**/api/events", () => undefined);
    let release = (): void => undefined;
    const held = new Promise<void>((resolve) => (release = resolve));
    let asked = false;
    await page.route("**/api/sessions/*", async (route) => {
      const response = await route.fetch();
      // The first decision's work is answered only after the second one has its own.
      if ((await readBody(response)).includes("Fictional summary of Switching-1.")) {
        asked = true;
        await held;
      }
      await route.fulfill({ response }).catch(() => undefined);
    });
    await page.goto(`/knowledge/decisions?project=${fixture.id}`);
    const summary = page.getByTestId("decision-work-summary");
    const gaps = page.getByTestId("decision-work-gaps");

    await decisionRow(page, fixture.decisions[0]!).getByRole("button").click();
    await expect.poll(() => asked).toBe(true);
    await decisionRow(page, fixture.decisions[1]!).getByRole("button").click();
    await expect(summary).toHaveText("Fictional summary of Switching-2.");
    release();
    await expect(gaps).toContainText("Fictional Switching gap 2");

    // Back on the first one, its own work shows and the second one's is gone.
    await decisionRow(page, fixture.decisions[0]!).getByRole("button").click();
    await expect(summary).toHaveText("Fictional summary of Switching-1.");
    await expect(gaps).not.toContainText("gap 2");
    await expect(
      page
        .getByTestId("agent-decision-reader")
        .getByRole("button", { name: tt("knowledge.readWholeWork", { title: "Fictional work Switching-1" }) }),
    ).toBeVisible();
  });

  test("never shows the previous decision's work while the next one is still being read", async ({ page, request }) => {
    const fixture = await seedDecisions(request, "Slow", 2);
    // No news of other tests' writes, which would have the page read again as this one ends.
    await page.route("**/api/events", () => undefined);
    await page.route("**/api/sessions/*", async (route) => {
      const response = await route.fetch();
      // The second decision's work never arrives.
      if (!(await readBody(response)).includes("Fictional summary of Slow-2."))
        await route.fulfill({ response }).catch(() => undefined);
    });
    await page.goto(`/knowledge/decisions?project=${fixture.id}`);
    const summary = page.getByTestId("decision-work-summary");
    await decisionRow(page, fixture.decisions[0]!).getByRole("button").click();
    await expect(summary).toHaveText("Fictional summary of Slow-1.");

    await decisionRow(page, fixture.decisions[1]!).getByRole("button").click();
    await expect(page.getByTestId("agent-decision-reader")).toContainText(fixture.decisions[1]!);
    await expect(summary).toHaveCount(0);
  });

  test("keeps confirm and overturn usable when the work cannot be read", async ({ page, request }) => {
    const fixture = await seedDecisions(request, "Unreadable", 1);
    await page.route("**/api/sessions/*", (route) => route.fulfill({ status: 500, json: { error: "fictional" } }));
    await page.goto(`/knowledge/decisions?project=${fixture.id}`);
    await decisionRow(page, fixture.decisions[0]!).getByRole("button").click();
    const reader = page.getByTestId("agent-decision-reader");

    await expect(reader.getByText(tt("knowledge.workSummaryUnavailable"))).toBeVisible();
    await expect(reader.getByRole("button", { name: tt("knowledge.overturnDecision") })).toBeEnabled();
    await expect(reader.getByRole("button", { name: tt("common.confirm") })).toBeEnabled();
    await reader.getByRole("button", { name: tt("common.confirm") }).click();
    await expect(decisionRow(page, fixture.decisions[0]!)).toHaveCount(0);
  });

  test("shows all four page notices without a click", async ({ page, request }) => {
    const { id } = await seedNoticePage(request);
    await page.goto(`/knowledge/pages?project=${id}`);
    await page.getByTestId("knowledge-page-row").getByRole("button", { name: PAGE_TITLE, exact: true }).click();
    const reader = page.getByTestId("knowledge-page-reader");

    await expect(reader.getByText(tt("knowledge.pageSourcesChanged"), { exact: true })).toBeVisible();
    await expect(reader.getByText(tt("knowledge.pageHasNewWork", { count: 1 }), { exact: true })).toBeVisible();
    // A filling page is said in one line with how full it is, not in a box.
    await expect(reader.getByTestId("knowledge-page-limit")).toContainText("93%");
    await expect(reader.getByText(tt("knowledge.pageRequestedReason"), { exact: true })).toBeVisible();
  });

  test("snoozes a decision's reminder from the bell and leaves the decision waiting", async ({ page, request }) => {
    const fixture = await seedDecisions(request, "Snoozing", 1);
    await page.goto(`/knowledge/decisions?project=${fixture.id}`);
    await decisionRow(page, fixture.decisions[0]!).getByRole("button").click();
    const bell = page.getByRole("button", { name: tt("attention.snooze"), exact: true });

    await bell.click();
    await expect(page.getByText(tt("knowledge.reminderSnoozed"))).toBeVisible();
    const suppressed = await request.get(`/api/attention?projectId=${fixture.id}&kind=decision&view=suppressed`);
    expect(await suppressed.json()).toMatchObject({ items: [{ preference: { state: "snoozed" } }] });
    await expect(decisionRow(page, fixture.decisions[0]!)).toBeVisible();

    await bell.click();
    await expect(page.getByText(tt("knowledge.noReminderToSnooze"))).toBeVisible();
  });

  test("keeps the search behind its icon and drops the words when it closes", async ({ page, request }) => {
    const { id, root } = await project(request, "Search");
    const sessionId = await finalize(request, root, "search-source");
    withAgentStore((store) => {
      store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `knowledge-design-search-${id}`,
          sessionId,
          kind: "pattern",
          title: "Fictional mooring habit",
          body: "Fictional.",
        },
        "agent",
      );
    });
    await page.goto(`/knowledge/list?project=${id}`);
    const box = page.getByRole("searchbox", { name: tt("knowledge.searchKnowledge") });
    const icon = page.getByRole("button", { name: tt("sessions.moreFilters"), exact: true });
    const row = page.getByTestId("knowledge-row");
    await expect(row).toHaveCount(1);
    await expect(box).toHaveCount(0);
    // A chosen project alone is not a filter of this column.
    const clear = page.getByRole("button", { name: tt("common.clearFilters"), exact: true });
    await expect(clear).toHaveCount(0);

    await icon.click();
    await expect(box).toBeFocused();
    await box.fill("nothing matches this");
    await expect(row).toHaveCount(0);
    await expect(clear.first()).toBeVisible();
    await icon.click();
    await expect(box).toHaveCount(0);
    await expect(row).toHaveCount(1);

    await row.getByRole("button").click();
    const source = page.getByTestId("knowledge-source");
    await expect(source).toContainText("Fictional work search-source");
    await expect(source).toContainText(tt("knowledge.sourceWork"));
  });

  for (const width of [1440, 1800, 1024, 390]) {
    test(`places the record facts for a ${width}px window`, async ({ page, request }) => {
      const { id, root } = await project(request, `Facts ${width}`);
      withAgentStore((store) => {
        store.recordKnowledge(
          {
            projectRoot: root,
            idempotencyKey: `knowledge-design-facts-${id}`,
            kind: "pattern",
            title: "Fictional long habit",
            body: Array.from({ length: 80 }, (_, index) => `Fictional line ${index}.`).join("\n\n"),
          },
          "agent",
        );
      });
      await page.setViewportSize({ width, height: 800 });
      await page.goto(`/knowledge/list?project=${id}`);
      await page.getByTestId("knowledge-row").getByRole("button").click();
      const reader = page.getByTestId("knowledge-reader");
      const heading = reader.getByRole("heading", { level: 2 });
      const facts = page.locator(".record-facts:visible");
      await expect(facts).toHaveCount(1);
      // The tools stay at the toolbar's right end at every width, above the facts column where there is one.
      const tools = page.getByTestId("reader-tools");
      await expect(reader.getByTestId("reader-tools")).toHaveCount(1);
      // Both places end where the agreed screens put the last button; below 768px the toolbar keeps its column.
      if (width >= 768) {
        await expect.poll(async () => Math.abs((await toolsInset(page)) - TOOLS_INSET)).toBeLessThanOrEqual(1);
      } else {
        await expect
          .poll(async () => {
            const [box, around] = await Promise.all([tools.boundingBox(), reader.boundingBox()]);
            return Math.abs(around!.x + around!.width - (box!.x + box!.width));
          })
          .toBeLessThan(1);
      }
      if (width >= 1440) {
        // One line, above the facts and level with the toolbar over the text.
        const [line, bar, below] = await Promise.all([
          tools.boundingBox(),
          reader.getByRole("toolbar").boundingBox(),
          facts.boundingBox(),
        ]);
        expect(line!.height).toBeLessThan(56);
        expect(Math.abs(line!.y + line!.height / 2 - (bar!.y + bar!.height / 2))).toBeLessThan(2);
        expect(line!.y).toBeLessThan(below!.y);
      }
      const [headingBox, factsBox, readerBox] = await Promise.all([
        heading.boundingBox(),
        facts.boundingBox(),
        reader.boundingBox(),
      ]);

      if (width >= 1440) {
        expect(factsBox!.x).toBeGreaterThanOrEqual(readerBox!.x + readerBox!.width - 1);
        // Each column scrolls by itself: scrolling the text leaves the facts where they are.
        await heading.hover();
        await page.mouse.wheel(0, 600);
        await expect.poll(async () => (await heading.boundingBox())!.y).toBeLessThan(headingBox!.y - 100);
        expect((await facts.boundingBox())!.y).toBe(factsBox!.y);
      } else {
        expect(factsBox!.y).toBeGreaterThanOrEqual(headingBox!.y + headingBox!.height - 1);
        expect(factsBox!.x).toBeLessThan(headingBox!.x + headingBox!.width);
      }
    });
  }
});
