import { expect, test, type Page } from "@playwright/test";
import { tt } from "./helpers/i18n.js";
import { seedLongHistory } from "./helpers/long-history.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

let server: OwnServer;

const LISTS = [
  { name: "decisions", testid: "agent-decision-review", asks: (url: URL) => url.pathname === "/api/session-decisions" },
  {
    name: "possibly stale Knowledge",
    testid: "knowledge-stale",
    asks: (url: URL) => url.pathname === "/api/knowledge" && url.searchParams.has("possiblyStale"),
  },
  {
    name: "candidates",
    testid: "knowledge-candidates",
    asks: (url: URL) => url.pathname === "/api/knowledge/candidates",
  },
] as const;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startOwnServer("pending-late-lists");
  seedLongHistory(server.database);
});
test.afterAll(() => server?.stop());

/** Opens the page with one list held back and the two others answered; the answer lets it go. */
async function openWithout(page: Page, late: (typeof LISTS)[number]): Promise<() => void> {
  await page.setViewportSize({ width: 1440, height: 900 });
  let letGo: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  await page.route(late.asks, async (route) => {
    await held;
    await route.continue();
  });
  const others = LISTS.filter((list) => list !== late).map((list) =>
    page.waitForResponse((response) => list.asks(new URL(response.url()))),
  );
  await page.goto(`${server.url}/knowledge/decisions`);
  await Promise.all(others);
  await expect(page.getByTestId("knowledge-pending")).toBeVisible();
  // The answers that came are drawn before anything is measured.
  await page.waitForTimeout(300);
  return letGo;
}

/** Where everything that can be pressed in the list column's body stands, by the words on it. */
function pressable(page: Page): Promise<Record<string, number>> {
  return page
    .getByTestId("knowledge-pending")
    .locator("button, a")
    .evaluateAll((found) =>
      Object.fromEntries(
        found.map((element) => [
          `${element.closest("[data-pending-key]")?.getAttribute("data-pending-key") ?? ""} ${element.textContent!.trim()}`,
          Math.round(element.getBoundingClientRect().top),
        ]),
      ),
    );
}

test.describe("lists that answer late @cross-browser", () => {
  for (const late of LISTS) {
    test(`nothing that can be pressed moves when the ${late.name} come last`, async ({ page }) => {
      const letGo = await openWithout(page, late);
      const before = await pressable(page);
      letGo();
      await expect(page.getByTestId(late.testid).locator("[data-pending-key]").first()).toBeVisible();
      await expect(page.getByRole("button", { name: tt("knowledge.askCandidatesRow") })).toBeVisible();
      await page.waitForTimeout(300);

      const after = await pressable(page);
      expect(Object.keys(after).length).toBeGreaterThan(Object.keys(before).length);
      expect(Object.fromEntries(Object.keys(before).map((key) => [key, after[key]]))).toEqual(before);
    });
  }

  test("a press on the request for candidates is not lost to a list that comes while it is held", async ({ page }) => {
    const letGo = await openWithout(page, LISTS[0]);
    setTimeout(letGo, 1_000);
    await page.getByRole("button", { name: tt("knowledge.askCandidatesRow") }).hover();
    await page.mouse.down();
    await expect(page.locator("[data-pending-key^='decision:']").first()).toBeVisible();
    await page.mouse.up();

    await expect(page.getByTestId("knowledge-candidate-requests")).toBeVisible();
  });
});
