// Reproduction of #647: "Next" in a Session opened from a single-project report jumps to a Session outside that report.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { filterMenu } from "../../e2e/helpers/filter-menu.js";
import { textIn } from "../../e2e/helpers/i18n.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("Next from a Session opened in a single-project report stays in that report after a cross-project search", async ({
  page,
  request,
}) => {
  for (const [name, title] of [
    ["Rollover Alpha", "Rollover review alpha"],
    ["Rollover Beta", "Rollover review beta"],
  ]) {
    const root = mkdtempSync(join(tmpdir(), "rollover-fictional-"));
    roots.push(root);
    const created = await request.post("/api/projects", { data: { name, rootPath: root } });
    const project = (await created.json()) as { id: string };
    await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `rollover-${name.split(" ")[1].toLowerCase()}`,
        title,
        summary: "Fictional session.",
        changedFiles: ["src/a.ts"],
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      },
    });
    expect(saved.ok()).toBeTruthy();
  }
  // 1. A search that matches one Session in each project fills the Session sequence with both.
  await expect
    .poll(
      async () =>
        ((await (await request.get("/api/sessions?q=Rollover")).json()) as { items?: unknown[] }).items?.length,
    )
    .toBe(2);
  await page.goto("/sessions?q=Rollover");
  // 2. In the same tab, open project A's report and one Session from the source evidence.
  await page.getByRole("link", { name: textIn("zh-TW", "nav.workReports") }).click();
  await filterMenu(page, textIn("zh-TW", "common.project")).click();
  await page.getByRole("menuitemradio", { name: "Rollover Alpha", exact: true }).click();
  await page.getByRole("tab", { name: /證據/ }).click();
  await page.getByRole("tabpanel").getByText("Verification Passed").first().click();
  const detail = page.getByRole("dialog").filter({ hasText: "Rollover review alpha" });
  await expect(detail).toBeVisible();
  // 3. Next and previous must not leave the report.
  const beta = page.getByRole("dialog").filter({ hasText: "Rollover review beta" });
  for (const key of ["j", "k"]) {
    await page.keyboard.press(key);
    await page.waitForTimeout(500);
    await expect(beta).toHaveCount(0);
    await expect(detail).toBeVisible();
  }
});
