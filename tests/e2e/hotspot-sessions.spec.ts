import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { tt, ttPattern } from "./helpers/i18n.js";

let root = "";
let projectId = "";
test.beforeAll(async ({ request }) => {
  root = mkdtempSync(join(tmpdir(), "hotspot-fictional-"));
  const project = await request.post("/api/projects", { data: { name: "Hotspot Orchard", rootPath: root } });
  projectId = ((await project.json()) as { id: string }).id;
  expect((await request.patch(`/api/projects/${projectId}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  // One more than the list's page.
  for (let i = 0; i < 21; i++) {
    const response = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `hotspot-members-${root}-${i}`,
        title: `Hotspot fictional work ${i}`,
        summary: "Fictional evidence.",
        changedFiles: ["src/orchard.ts"],
        verification: { status: "passed" },
        completedAt: new Date(Date.now() - (21 - i) * 60_000).toISOString(),
      },
    });
    expect(response.ok()).toBeTruthy();
  }
});
test.afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test("lists every Session of a file hotspot and opens one", async ({ page }) => {
  // Other tests write to the same server meanwhile, and a write starts the list over at its first page.
  await page.route("**/api/events", () => undefined);
  await page.goto(`/graph/hotspots?project=${projectId}`);
  const row = page.getByTestId("graph-hotspots").getByTestId("hotspot").filter({ hasText: "src/orchard.ts" });
  await row.getByRole("button").click();
  const all = page.getByTestId("hotspot-all-sessions");
  await all.focus();
  await page.keyboard.press("Enter");
  const panel = page.getByRole("dialog", { name: tt("graph.hotspotWorkRecords") });
  await expect(panel.getByTestId("hotspot-session")).toHaveCount(20);
  await expect(panel.getByTestId("hotspot-sessions-meta")).toContainText("Hotspot Orchard");
  await page.keyboard.press("Escape");
  await expect(panel).toBeHidden();
  await expect(all).toBeFocused();

  await page.keyboard.press("Enter");
  await panel.getByTestId("hotspot-sessions-more").click();
  await expect(panel.getByTestId("hotspot-session")).toHaveCount(21);
  await expect(panel.getByTestId("hotspot-sessions-more")).toBeHidden();
  await panel.getByRole("button", { name: "Hotspot fictional work 0", exact: true }).click();
  // The Session stands beside the list, in the reader's place.
  const detail = page.getByRole("region", { name: tt("session.sessionDetails") });
  await expect(detail).toContainText("Hotspot fictional work 0");
  await expect(panel).toBeHidden();
  await page.keyboard.press("Escape");
  await expect(detail).toBeHidden();
  await expect(all).toBeFocused();
  await expect(row).toContainText(ttPattern("graph.changeCount"));
});
