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
