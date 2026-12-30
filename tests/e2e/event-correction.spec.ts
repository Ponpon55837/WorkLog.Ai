import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { withAgentStore } from "./helpers/agent-store.js";
import { tt } from "./helpers/i18n.js";

const projectRoot = fileURLToPath(new URL("../../e2e-event-correction-fixture", import.meta.url));
const FIRST = "2026-11-01T10:00:00.000Z";
const CORRECTED = "2026-11-02T12:30:00.000Z";

test("shows what a corrected value was and what it became @cross-browser", async ({ page, request }, info) => {
  const project = await request.post("/api/projects", { data: { rootPath: projectRoot, name: "Orchard corrections" } });
  const { id } = (await project.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBe(true);
  const response = await request.post("/api/work/finalize", {
    data: {
      projectRoot,
      idempotencyKey: `event-correction-${info.project.name}-${process.pid}-${info.repeatEachIndex}`,
      title: "Harvest report",
      summary: "Synthetic record.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "passed", summary: "Unit tests." },
      completedAt: FIRST,
    },
  });
  expect(response.ok(), await response.text()).toBe(true);
  const sessionId = ((await response.json()) as { session: { id: string } }).session.id;
  withAgentStore((store) => store.updateSessionMetadata({ sessionId, completedAt: CORRECTED }));

  await page.goto(`/sessions?session=${sessionId}`);
  const panel = page.locator(".ui-side-panel");
  await panel.locator("summary", { hasText: tt("session.sectionEvents") }).click();
  const correction = panel.getByTestId("event-correction");
  await expect(correction).toHaveCount(1);
  await expect(correction.locator("dl")).toBeHidden();

  await correction.locator("summary").focus();
  await page.keyboard.press("Enter");
  await expect(correction.locator("dt")).toHaveText([tt("session.correctionPrevious"), tt("session.correctionNext")]);
  // Each side names its own day and time; how they are written is the page's own date format.
  await expect(correction.locator("dd").nth(0)).toHaveText(/2026.*11.*1\D.*10:00/);
  await expect(correction.locator("dd").nth(1)).toHaveText(/2026.*11.*2\D.*12:30/);

  await page.setViewportSize({ width: 390, height: 844 });
  expect(await correction.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
});
