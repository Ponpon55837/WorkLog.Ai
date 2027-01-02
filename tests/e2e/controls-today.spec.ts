// The controls of the Today page outside its list of reminders, and of the reader beside it.
import { expect, test } from "@playwright/test";
import { addWork, closeShop, openShop, read, send, type Shop } from "./click-a/shop.js";
import { expectRetryReads } from "./helpers/controls.js";
import { tt } from "./helpers/i18n.js";
import { openOverview } from "./helpers/overview.js";

const DECISION = "Use the blue paint";

let shop: Shop;

test.beforeAll(async ({ request }) => {
  shop = await openShop(request);
  await addWork(request, shop, "Paint the door", { decisions: [{ text: DECISION, origin: "agent_autonomous" }] });
  const knowledge = async (title: string, more: object = {}) =>
    send<{ knowledge: { id: string } }>(request, "post", `${shop.server.url}/api/knowledge`, {
      projectRoot: shop.root,
      idempotencyKey: title,
      kind: "pattern",
      title,
      body: `${title}.`,
      ...more,
    });
  const { knowledge: replaced } = await knowledge("Close at six");
  for (const title of ["Close at seven", "Close at eight"]) await knowledge(title, { supersedesId: replaced.id });
});

test.afterAll(() => closeShop(shop));

test.describe("the Today page @cross-browser", () => {
  test("the week strip goes back a week and forward to this one", async ({ page }) => {
    await page.goto(`${shop.server.url}/dashboard`);
    const first = page.locator(".today-week [data-date]").first();
    const monday = (await first.getAttribute("data-date"))!;
    const before = new Date(`${monday}T00:00:00Z`);
    before.setUTCDate(before.getUTCDate() - 7);
    const next = page.getByRole("button", { name: tt("dashboard.nextWeek") });
    await expect(next).toBeDisabled();
    await page.getByRole("button", { name: tt("dashboard.previousWeek") }).click();
    await expect(first).toHaveAttribute("data-date", before.toISOString().slice(0, 10));
    await next.click();
    await expect(first).toHaveAttribute("data-date", monday);
  });

  test("the year of activity that could not be read is read again", async ({ page }) => {
    const activity = page.getByTestId("dashboard-activity");
    await expectRetryReads(page, {
      url: "**/api/insights/activity*",
      open: async () => {
        await page.goto(`${shop.server.url}/dashboard`);
        await openOverview(page);
      },
      failure: activity,
      shows: activity.getByRole("group", { name: tt("dashboard.activityCalendarLabel") }),
    });
  });

  test("an Agent's decision is kept as knowledge from the reader", async ({ page, request }) => {
    await page.goto(`${shop.server.url}/dashboard?attentionKind=decision`);
    const reader = page.getByTestId("attention-reader");
    await expect(reader).toContainText(DECISION);
    await reader.getByRole("button", { name: tt("knowledge.turnIntoKnowledge") }).click();
    const editor = page.getByRole("dialog", { name: tt("knowledge.turnAgentDecisionIntoKnowledge") });
    await editor.getByRole("textbox", { name: tt("knowledge.title") }).fill("Blue doors");
    await editor.getByRole("button", { name: tt("knowledge.createAndLinkKnowledge") }).click();
    await expect(editor).toBeHidden();
    const { items } = await read<{ items: { title: string; body: string }[] }>(
      request,
      `${shop.server.url}/api/knowledge?projectId=${shop.id}`,
    );
    expect(items.find(({ title }) => title === "Blue doors")?.body).toContain(DECISION);
  });

  test("the rules of a fork that could not be read are read again", async ({ page }) => {
    const fork = page.getByTestId("knowledge-fork");
    await expectRetryReads(page, {
      url: "**/api/knowledge/*/fork*",
      open: () => page.goto(`${shop.server.url}/dashboard?attentionKind=knowledge`),
      failure: fork,
      shows: fork.getByTestId("knowledge-fork-rule"),
    });
  });
});
