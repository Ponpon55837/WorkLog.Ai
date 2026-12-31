import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";

type Fixture = { projectId: string; root: string; texts: string[] };

const FIXTURE_NAME = "Decision Review Fixture";

async function seed(request: APIRequestContext, count: number): Promise<Fixture> {
  const root = mkdtempSync(join(tmpdir(), "decision-review-fictional-"));
  const created = await request.post("/api/projects", { data: { name: FIXTURE_NAME, rootPath: root } });
  expect(created.ok()).toBeTruthy();
  const project = (await created.json()) as { id: string };
  expect((await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  const texts = Array.from(
    { length: count },
    (_, index) => `Fictional review choice ${project.id.slice(0, 6)} ${index + 1}`,
  );
  const finalized = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `decision-review-${project.id}`,
      title: "Decision review source",
      summary: "Fictional Agent choices wait for review.",
      // Older than every other spec's Sessions, so these never reach the top of shared lists.
      completedAt: "2024-01-15T00:00:00.000Z",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: texts.map((text) => ({ text, origin: "agent_autonomous" })),
        verification: [],
        nextSteps: [],
      },
      changedFiles: [],
      verification: { status: "passed", summary: "Fictional browser verification." },
    },
  });
  expect(finalized.ok()).toBeTruthy();
  return { projectId: project.id, root, texts };
}

async function reviewStatuses(request: APIRequestContext, fixture: Fixture): Promise<Record<string, string>> {
  const response = await request.get("/api/session-decisions", {
    params: { projectRoot: fixture.root, status: "all", limit: "200" },
  });
  const body = (await response.json()) as { items: Array<{ text: string; reviewStatus: string }> };
  return Object.fromEntries(body.items.map((item) => [item.text, item.reviewStatus]));
}

function row(page: Page, text: string) {
  return page.getByTestId("agent-decision-item").filter({ hasText: text });
}

/** Design change: a row opens the decision beside the list, where its actions are. */
async function open(page: Page, text: string) {
  await row(page, text).getByRole("button").click();
  const reader = page.getByTestId("agent-decision-reader");
  await expect(reader).toContainText(text);
  return reader;
}

function rejectDialog(page: Page, count: number) {
  return page.getByRole("dialog", { name: tt("knowledge.rejectDecisionsTitle", { count }) });
}

const entriesTab = new RegExp(`^${tt("knowledge.entries")}`);

test.describe("Agent decision review", () => {
  // The shared e2e database also feeds the Reports page, which lists only a few decisions.
  test.afterAll(() => {
    const databasePath = process.env.WORK_INTELLIGENCE_E2E_DB;
    if (!databasePath) return;
    const db = new DatabaseSync(databasePath, { timeout: 5_000 });
    db.exec("PRAGMA foreign_keys = ON");
    try {
      db.prepare("DELETE FROM projects WHERE name = ?").run(FIXTURE_NAME);
    } finally {
      db.close();
    }
  });

  test("makes Confirm the one primary action and keeps Turn into Knowledge in the More menu", async ({
    page,
    request,
  }) => {
    const fixture = await seed(request, 1);
    await page.goto(`/knowledge/decisions?project=${fixture.projectId}`);
    const item = await open(page, fixture.texts[0]!);
    const confirm = item.getByRole("button", { name: tt("common.confirm") });
    const reject = item.getByRole("button", { name: tt("knowledge.overturnDecision") });
    await expect(confirm).toBeVisible();

    const background = (locator: typeof confirm) => locator.evaluate((node) => getComputedStyle(node).backgroundColor);
    expect(await background(confirm)).not.toBe(await background(reject));
    // Saving it as Knowledge is one button of the toolbar, and also in the menu with what else it can be done with.
    await expect(item.getByRole("button", { name: tt("knowledge.turnIntoKnowledge") })).toHaveCount(1);
    await item.getByRole("button", { name: tt("knowledge.more") }).click();
    await expect(page.getByRole("menuitem", { name: tt("knowledge.turnIntoKnowledge") })).toBeVisible();
  });

  test("confirms at once without an undo and moves focus to the next decision", async ({ page, request }) => {
    const fixture = await seed(request, 2);
    await page.goto(`/knowledge/decisions?project=${fixture.projectId}`);
    const first = row(page, fixture.texts[0]!);
    const reader = await open(page, fixture.texts[0]!);
    await reader.getByRole("button", { name: tt("common.confirm") }).click();

    await expect(first).toHaveCount(0);
    await expect(page.getByText(tt("knowledge.agentAutonomousDecisionConfirmed"))).toBeVisible();
    await expect(page.getByRole("button", { name: tt("common.undo") })).toHaveCount(0);
    // Design change: the next decision opens beside the list, with focus on its Confirm.
    await expect(reader).toContainText(fixture.texts[1]!);
    await expect(reader.getByRole("button", { name: tt("common.confirm") })).toBeFocused();
    expect((await reviewStatuses(request, fixture))[fixture.texts[0]!]).toBe("confirmed");
  });

  test("asks before rejecting one decision and keeps it when the question is declined", async ({ page, request }) => {
    const fixture = await seed(request, 1);
    await page.goto(`/knowledge/decisions?project=${fixture.projectId}`);
    const item = row(page, fixture.texts[0]!);
    const reader = await open(page, fixture.texts[0]!);

    await reader.getByRole("button", { name: tt("knowledge.overturnDecision") }).click();
    await rejectDialog(page, 1)
      .getByRole("button", { name: tt("common.cancel") })
      .click();
    await expect(item).toBeVisible();
    expect((await reviewStatuses(request, fixture))[fixture.texts[0]!]).toBe("pending");

    await reader.getByRole("button", { name: tt("knowledge.overturnDecision") }).click();
    await rejectDialog(page, 1)
      .getByRole("button", { name: tt("knowledge.overturnDecision") })
      .click();
    await expect(item).toHaveCount(0);
    expect((await reviewStatuses(request, fixture))[fixture.texts[0]!]).toBe("rejected");
  });

  test("skips a reject when the decision was reviewed elsewhere while the question was open", async ({
    page,
    request,
  }) => {
    const fixture = await seed(request, 2);
    await page.goto(`/knowledge/decisions?project=${fixture.projectId}`);
    const item = row(page, fixture.texts[0]!);
    const reader = await open(page, fixture.texts[0]!);
    await reader.getByRole("button", { name: tt("knowledge.overturnDecision") }).click();
    const dialog = rejectDialog(page, 1);
    await expect(dialog).toBeVisible();

    const listed = (await (
      await request.get("/api/session-decisions", { params: { projectRoot: fixture.root, status: "pending" } })
    ).json()) as { items: Array<{ id: string; text: string }> };
    const id = listed.items.find((entry) => entry.text === fixture.texts[0])!.id;
    const confirmed = await request.patch(`/api/session-decisions/${id}/review`, {
      data: { projectRoot: fixture.root, reviewStatus: "confirmed" },
    });
    expect(confirmed.ok()).toBeTruthy();
    await expect(item).toHaveCount(0);

    await dialog.getByRole("button", { name: tt("knowledge.overturnDecision") }).click();
    await expect(page.getByText(tt("knowledge.decisionNoLongerPending"))).toBeVisible();
    expect((await reviewStatuses(request, fixture))[fixture.texts[0]!]).toBe("confirmed");
  });

  test("keeps focus on its decision when an earlier one is reviewed elsewhere", async ({ page, request }) => {
    const fixture = await seed(request, 3);
    await page.goto(`/knowledge/decisions?project=${fixture.projectId}`);
    const items = page.getByTestId("agent-decision-item");
    await expect(items).toHaveCount(3);
    const [reviewedId, focusedId] = await Promise.all(
      [0, 2].map(async (index) => (await items.nth(index).getAttribute("data-decision-id"))!),
    );
    // Design change: Confirm belongs to the decision open beside the list.
    await page.locator(`[data-decision-id="${focusedId}"]`).getByRole("button").click();
    const confirm = page.getByTestId("agent-decision-reader").getByRole("button", { name: tt("common.confirm") });
    await confirm.focus();

    const reviewed = await request.patch(`/api/session-decisions/${reviewedId}/review`, {
      data: { projectRoot: fixture.root, reviewStatus: "confirmed" },
    });
    expect(reviewed.ok()).toBeTruthy();
    await expect(items).toHaveCount(2);
    await expect(confirm).toBeFocused();
  });

  test("keeps focus inside the list box when a batch empties it", async ({ page, request }) => {
    const fixture = await seed(request, 2);
    await page.goto(`/knowledge/decisions?project=${fixture.projectId}`);
    // Design change: selecting several is turned on first.
    await page.getByRole("button", { name: tt("knowledge.batchSelect") }).click();
    await page.getByRole("checkbox", { name: tt("knowledge.selectAllDecisionsInList") }).check();
    await page.getByRole("button", { name: tt("knowledge.confirmSelected") }).click();

    await expect(page.getByText(tt("knowledge.noDecisionsToConfirm"))).toBeVisible();
    await expect
      .poll(() => page.evaluate(() => document.activeElement?.closest("[data-testid='knowledge-pending']") !== null))
      .toBe(true);
  });

  test("selects decisions and confirms or rejects the selection", async ({ page, request }) => {
    const fixture = await seed(request, 5);
    await page.goto(`/knowledge/decisions?project=${fixture.projectId}`);
    await expect(row(page, fixture.texts[0]!)).toBeVisible();
    await expect(page.getByTestId("decision-batch-toolbar")).toHaveCount(0);

    // Design change: selecting several is turned on first.
    await page.getByRole("button", { name: tt("knowledge.batchSelect") }).click();
    await page.getByRole("checkbox", { name: tt("knowledge.selectAllDecisionsInList") }).check();
    const summary = page.getByTestId("decision-selection-summary");
    await expect(summary).toHaveText(tt("knowledge.decisionsSelected", { count: 5 }));

    await page.getByRole("checkbox", { name: tt("knowledge.selectDecision", { text: fixture.texts[4]! }) }).uncheck();
    await expect(summary).toHaveText(tt("knowledge.decisionsSelected", { count: 4 }));
    await page.getByRole("button", { name: tt("knowledge.confirmSelected") }).click();

    await expect(page.getByText(tt("knowledge.decisionsConfirmed", { count: 4 }))).toBeVisible();
    await expect(page.getByTestId("decision-batch-toolbar")).toHaveCount(0);
    await expect(row(page, fixture.texts[0]!)).toHaveCount(0);
    await expect(row(page, fixture.texts[4]!)).toBeVisible();

    await page.getByRole("checkbox", { name: tt("knowledge.selectDecision", { text: fixture.texts[4]! }) }).check();
    await page.getByRole("button", { name: tt("knowledge.rejectSelected") }).click();
    await rejectDialog(page, 1)
      .getByRole("button", { name: tt("knowledge.overturnDecision") })
      .click();
    await expect(row(page, fixture.texts[4]!)).toHaveCount(0);

    const statuses = await reviewStatuses(request, fixture);
    expect(fixture.texts.slice(0, 4).map((text) => statuses[text])).toEqual(Array(4).fill("confirmed"));
    expect(statuses[fixture.texts[4]!]).toBe("rejected");
  });

  test("leaves every decision pending when the batch reject question is declined", async ({ page, request }) => {
    const fixture = await seed(request, 3);
    await page.goto(`/knowledge/decisions?project=${fixture.projectId}`);
    // Design change: selecting several is turned on first.
    await page.getByRole("button", { name: tt("knowledge.batchSelect") }).click();
    await page.getByRole("checkbox", { name: tt("knowledge.selectAllDecisionsInList") }).check();
    await page.getByRole("button", { name: tt("knowledge.rejectSelected") }).click();
    await rejectDialog(page, 3)
      .getByRole("button", { name: tt("common.cancel") })
      .click();

    await expect(page.getByTestId("decision-selection-summary")).toHaveText(
      tt("knowledge.decisionsSelected", { count: 3 }),
    );
    expect(Object.values(await reviewStatuses(request, fixture))).toEqual(Array(3).fill("pending"));
  });

  test("opens Turn into Knowledge with an empty title, the decision as content and the cursor in the content", async ({
    page,
    request,
  }) => {
    const fixture = await seed(request, 1);
    await page.goto(`/knowledge/decisions?project=${fixture.projectId}`);
    await (
      await open(page, fixture.texts[0]!)
    )
      .getByRole("button", { name: tt("knowledge.turnIntoKnowledge") })
      .click();

    const dialog = page.getByRole("dialog", { name: tt("knowledge.turnAgentDecisionIntoKnowledge") });
    await expect(dialog.getByLabel(tt("knowledge.title"))).toHaveValue("");
    await expect(dialog.getByLabel(tt("knowledge.title"))).toHaveAttribute(
      "placeholder",
      tt("knowledge.titlePlaceholder"),
    );
    await expect(dialog.getByText(tt("knowledge.titleHint"))).toBeVisible();
    await expect(dialog.getByLabel(tt("common.body"))).toHaveValue(fixture.texts[0]!);
    await expect(dialog.getByLabel(tt("common.body"))).toBeFocused();
    await expect(dialog.getByLabel(tt("knowledge.tags"))).toHaveValue("");
  });
});

test.describe("Work knowledge entry", () => {
  test("opens the decisions tab while something waits and keeps the URL bare", async ({ page, request }) => {
    await seed(request, 1);
    await page.goto("/");
    await page.getByTestId("nav-knowledge").click();

    await expect(page.getByRole("tab", { name: tt("knowledge.pendingTab") })).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/\/knowledge$/);

    await page.getByRole("tab", { name: entriesTab }).click();
    await expect(page).toHaveURL(/\/knowledge\/list/);
    await expect(page.getByRole("tab", { name: entriesTab })).toHaveAttribute("aria-selected", "true");
  });

  test("sends an older bare /knowledge link with list filters to the Knowledge tab", async ({ page, request }) => {
    await seed(request, 1);
    await page.goto("/knowledge?q=registry&kind=decision");

    await expect(page).toHaveURL(/\/knowledge\/list\?q=registry&kind=decision/);
    await expect(page.getByRole("tab", { name: entriesTab })).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("searchbox", { name: tt("knowledge.searchKnowledge") })).toHaveValue("registry");
  });

  test("falls back to Knowledge when the decision count cannot be read", async ({ page }) => {
    await page.route("**/api/session-decisions?*", (route) =>
      route.fulfill({ status: 500, json: { error: "Internal server error.", code: "internal_error" } }),
    );
    await page.goto("/knowledge");

    await expect(page.getByRole("tab", { name: entriesTab })).toHaveAttribute("aria-selected", "true");
  });

  test("opens Knowledge when nothing waits for review", async ({ page }) => {
    await page.route("**/api/session-decisions?*", (route) =>
      route.fulfill({ json: { outcome: "session_decisions", items: [], pendingCount: 0 } }),
    );
    await page.route("**/api/knowledge/candidates*", (route) =>
      route.fulfill({ json: { outcome: "knowledge_candidates", items: [], openRequests: [], backlog: [] } }),
    );
    await page.goto("/knowledge");

    await expect(page.getByRole("tab", { name: entriesTab })).toHaveAttribute("aria-selected", "true");
    await expect(page).toHaveURL(/\/knowledge$/);
  });

  test("counts what waits for an answer and is not put away on its tab", async ({ page, request }) => {
    await seed(request, 2);
    const waiting = async () => {
      const decisions = (await (await request.get("/api/session-decisions?status=pending&limit=1")).json()) as {
        pendingCount: number;
      };
      const candidates = (await (await request.get("/api/knowledge/candidates")).json()) as { total: number };
      const stale = (await (
        await request.get("/api/knowledge?status=active&possiblyStale=true&page=1&pageSize=1")
      ).json()) as { pageInfo: { total: number } };
      // Other specs of this server put reminders away, and the number leaves those records out.
      const away = (await (await request.get("/api/attention?view=suppressed&limit=50")).json()) as {
        items: Array<{ kind: string; reason: string }>;
        completeness: { state: string };
      };
      expect(away.completeness.state).toBe("complete");
      const putAway = away.items.filter(
        ({ kind, reason }) => kind === "decision" || (kind === "knowledge" && reason !== "forked"),
      ).length;
      return decisions.pendingCount + candidates.total + stale.pageInfo.total - putAway;
    };

    // Another spec may write to this server between the count and the page, so both are read again until they agree.
    await expect(async () => {
      const total = await waiting();
      expect(total).toBeGreaterThanOrEqual(2);
      await page.goto("/knowledge/list");
      await expect(page.getByRole("tab", { name: tt("knowledge.pendingTab") })).toHaveText(
        `${tt("knowledge.pendingTab")}${total}`,
        { timeout: 2_000 },
      );
    }).toPass({ timeout: 20_000 });
  });
});
