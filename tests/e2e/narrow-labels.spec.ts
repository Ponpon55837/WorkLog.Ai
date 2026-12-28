import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// English is the longer of the two languages.
test("the Knowledge tabs keep their own width on a narrow screen @cross-browser", async ({ page }) => {
  await page.addInitScript(() => window.localStorage.setItem("work-intelligence:locale", "en-US"));
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto("/knowledge/candidates");
  const tabs = page.getByRole("tablist", { name: textIn("en-US", "knowledge.workKnowledgeTabs") }).getByRole("tab");
  await expect(tabs).toHaveCount(3);
  const spill = () => tabs.evaluateAll((all) => all.map((tab) => tab.scrollWidth - tab.clientWidth));
  await expect.poll(spill).toEqual([0, 0, 0]);
});

// A chosen tab's fill must not touch its words: the same room on both sides, whatever the width.
for (const locale of ["zh-TW", "en-US"] as const) {
  test(`every tab keeps the same room on both sides of its words (${locale}) @cross-browser`, async ({ page }) => {
    await page.addInitScript((value) => window.localStorage.setItem("work-intelligence:locale", value), locale);
    for (const width of [390, 1024, 1440, 1800]) {
      await page.setViewportSize({ width, height: 844 });
      for (const path of ["/knowledge/pages", "/sessions", "/graph"]) {
        await page.goto(path);
        const tabs = page.getByRole("tablist").first().getByRole("tab");
        await expect(tabs.first()).toBeVisible();
        const rooms = await tabs.evaluateAll((all) =>
          all.map((tab) => {
            const words = document.createRange();
            words.selectNodeContents(tab);
            const inner = words.getBoundingClientRect();
            const outer = tab.getBoundingClientRect();
            return [inner.left - outer.left, outer.right - inner.right, tab.scrollWidth - tab.clientWidth];
          }),
        );
        for (const [left, right, spill] of rooms) {
          const where = `${width}px ${path}: ${JSON.stringify(rooms)}`;
          expect(Math.min(left!, right!), where).toBeGreaterThan(0);
          expect(Math.abs(left! - right!), where).toBeLessThanOrEqual(1);
          expect(spill, where).toBe(0);
        }
        // Nor may the row itself run past its column, where the last choice's count would be cut off. Counts of
        // one digit, whatever the other tests have stored by now: longer ones make any row scroll.
        const past = await page
          .getByRole("tablist")
          .first()
          .evaluate((track) => {
            for (const count of track.querySelectorAll(".ui-counter")) count.textContent = "8";
            return track.scrollWidth - track.clientWidth;
          });
        expect(past, `${width}px ${path}`).toBe(0);
      }
    }
  });
}

test("a chosen name with spaces stays on one line inside its box @cross-browser", async ({ page, request }) => {
  const root = mkdtempSync(join(tmpdir(), "long-choice-fictional-"));
  roots.push(root);
  const name = "Fictional project whose name is several words long";
  const { id } = (await (await request.post("/api/projects", { data: { name, rootPath: root } })).json()) as {
    id: string;
  };
  await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } });
  for (const width of [390, 1024, 1440]) {
    await page.setViewportSize({ width, height: 844 });
    for (const path of ["/sessions", "/reports"]) {
      await page.goto(`${path}?project=${id}`);
      const value = page.locator(".ui-select__value:visible", { hasText: name }).first();
      // A browser without the customizable select draws the choice itself, on one line.
      if (await page.evaluate(() => !CSS.supports("appearance", "base-select"))) return;
      await expect(value).toBeVisible();
      const past = await value.evaluate(
        (text) => text.getBoundingClientRect().height - text.closest("select")!.getBoundingClientRect().height,
      );
      expect(past, `${width}px ${path}`).toBeLessThanOrEqual(0);
    }
  }
});

test("a record names its Agent by product, not by the name it connected with @cross-browser", async ({
  page,
  request,
}) => {
  const root = mkdtempSync(join(tmpdir(), "agent-name-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", {
    data: { name: `Agent names ${root.slice(-6)}`, rootPath: root },
  });
  const { id } = (await created.json()) as { id: string };
  await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } });
  const finalized = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `agent-name-${id}`,
      title: "Fictional record",
      summary: "Fictional.",
      changedFiles: [],
      verification: { status: "not_run" },
    },
  });
  expect(finalized.ok(), await finalized.text()).toBe(true);
  const { session } = (await finalized.json()) as { session: { id: string } };

  // No news of other tests' writes, which would have the page read again as this one ends.
  await page.route("**/api/events", () => undefined);
  // Only an MCP connection names a client, so the detail is given one on its way to the page.
  await page.route(`**/api/sessions/${session.id}`, async (route) => {
    const response = await route.fetch();
    const detail = (await response.json()) as { session: object };
    await route.fulfill({ response, json: { ...detail, session: { ...detail.session, agentClient: "claude-code" } } });
  });
  await page.goto(`/sessions?session=${session.id}`);
  const facts = page.getByTestId("session-facts");
  await expect(facts).toContainText(textIn("zh-TW", "usage.agentClaudeCode"));
  await expect(facts).not.toContainText("claude-code");
});
