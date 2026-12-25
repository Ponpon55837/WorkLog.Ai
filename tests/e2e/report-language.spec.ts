// #626: switching the interface language reads the report page again, and its export and preview use the new language.
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { LANGUAGE_NAMES, textIn } from "./helpers/i18n.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("risks, evidence, the download and the preview follow the language picked on screen", async ({
  page,
  request,
}) => {
  const root = mkdtempSync(join(tmpdir(), "report-language-fictional-"));
  roots.push(root);
  // Browser projects and in-place retries share one server database.
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const project = (await (
    await request.post("/api/projects", { data: { name: `Language ${tag}`, rootPath: root } })
  ).json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const saved = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: tag,
      title: "Demo 期間摘要",
      summary: "Fictional session.",
      changedFiles: ["src/alpha.ts"],
      verification: { status: "failed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    },
  });
  expect(saved.ok()).toBeTruthy();

  const panel = page.getByRole("tabpanel");
  await page.goto(`/reports/evidence?project=${project.id}`);
  // Design change: the page names the generated kinds of evidence itself.
  await expect(panel).toContainText(textIn("zh-TW", "reports.changedFilesCount", { count: 1 }));
  await expect(panel).not.toContainText("1 file change recorded");
  // A search gives the evidence its own request, which the screen keeps apart from the report's.
  const searched = page.waitForResponse((response) => response.url().includes("evidenceQuery=alpha"));
  await page.getByPlaceholder(textIn("zh-TW", "reports.searchSessionsSourcesOrEvidence")).fill("alpha");
  await searched;
  await expect(panel).toContainText(textIn("zh-TW", "reports.changedFilesCount", { count: 1 }));

  // The language is switched from the command palette: the title bar menu this used is gone (red at c23f6a2).
  const reread = page.waitForResponse(
    (response) => response.url().includes("/api/reports?") && response.url().includes("locale=en-US"),
  );
  await page.keyboard.press("Control+k");
  await page
    .getByRole("option", { name: textIn("zh-TW", "palette.language", { language: LANGUAGE_NAMES["en-US"] }) })
    .click();
  await reread;
  // Design change: the generated kinds are worded by the page, so the re-read is seen in the request above.
  await expect(panel).toContainText("1 file changed");

  await page.locator("#report-tab-risks").click();
  // Design change: a change that did not pass is listed under its own heading, with the result.
  await expect(panel).toContainText(textIn("en-US", "reports.notFullyVerified"));
  await expect(panel.getByRole("img", { name: "Failed", exact: true })).toBeVisible();
  await expect(panel).toContainText(textIn("en-US", "reports.failedWithoutReason"));

  const pending = page.waitForEvent("download");
  await page.getByRole("button", { name: textIn("en-US", "common.export"), exact: true }).click();
  await page.getByRole("menuitem", { name: textIn("en-US", "reports.downloadMarkdown") }).click();
  const downloaded = readFileSync((await (await pending).path())!, "utf8");
  expect(downloaded).toContain("# Work Intelligence work report");
  expect(downloaded).toContain("- **Demo 期間摘要** — Fictional session.");
  expect(downloaded).not.toContain("## 期間摘要");

  await page.getByRole("button", { name: textIn("en-US", "reportCopy.basic"), exact: true }).click();
  const preview = page.getByRole("dialog").getByRole("textbox", { name: textIn("en-US", "reportCopy.preview") });
  await expect(preview).toHaveValue(downloaded);
});
