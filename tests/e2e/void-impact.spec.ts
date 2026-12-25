import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

let root = "";
test.afterAll(() => {
  if (root) rmSync(root, { recursive: true, force: true });
});

test("the void dialog lists what cites the Session and cancelling leaves it as it was", async ({ page, request }) => {
  root = mkdtempSync(join(tmpdir(), "wi-e2e-void-impact-"));
  const project = (await (
    await request.post("/api/projects", { data: { name: "Fictional void preview", rootPath: root } })
  ).json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const { session } = (await (
    await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: `void-impact-${root}`,
        title: "Fictional cited work",
        summary: "Fictional completed work.",
        completedAt: "2026-09-10T12:00:00Z",
        changedFiles: [],
        verification: { status: "passed" },
      },
    })
  ).json()) as { session: { id: string } };
  const { request: synthesis } = (await (
    await request.post("/api/reports/synthesis-requests", {
      data: { period: "week", date: "2026-09-10", projectId: project.id },
    })
  ).json()) as { request: { id: string } };
  await request.get(`/api/reports/synthesis-requests/${synthesis.id}/context`);
  const saved = await request.post("/api/reports/summaries", {
    data: {
      requestId: synthesis.id,
      title: "Fictional citing report",
      executiveSummary: "Fictional summary.",
      themes: [{ title: "Theme", detail: "Detail.", sourceSessionIds: [session.id] }],
      highlights: [],
      verification: [],
      risks: [],
      decisions: [],
      nextSteps: [],
      sourceSessionIds: [session.id],
      generatedByAgent: "fixture",
      promptVersion: "fixture-v1",
    },
  });
  expect(saved.ok()).toBeTruthy();

  await page.goto(`/sessions?session=${session.id}`);
  await page.getByRole("button", { name: textIn("zh-TW", "session.moreActions") }).click();
  await page.getByRole("menuitem", { name: textIn("zh-TW", "session.voidSession") }).click();
  const dialog = page.getByRole("dialog", { name: textIn("zh-TW", "session.voidSession") });
  const impact = dialog.getByTestId("void-impact");
  await impact.getByText(textIn("zh-TW", "session.voidImpactShowList")).click();
  await expect(impact.getByRole("link", { name: "Fictional citing report" })).toBeVisible();
  await dialog.getByRole("button", { name: textIn("zh-TW", "common.cancel") }).click();
  await expect(dialog).toBeHidden();
  const detail = (await (await request.get(`/api/sessions/${session.id}`)).json()) as {
    session: { voided?: { at: string } };
  };
  expect(detail.session.voided).toBeUndefined();

  await page.getByRole("button", { name: textIn("zh-TW", "session.moreActions") }).click();
  await page.getByRole("menuitem", { name: textIn("zh-TW", "session.voidSession") }).click();
  await impact.getByText(textIn("zh-TW", "session.voidImpactShowList")).click();
  await impact.getByRole("link", { name: "Fictional citing report" }).click();
  await expect(page).toHaveURL(/\/reports\?period=week&date=\d{4}-\d{2}-\d{2}&project=/);
  await expect(page.getByRole("dialog")).toHaveCount(0);
});
