// Reproduction of #630: choosing one of two same-named Knowledge records opens a list with both and neither selected.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { textIn } from "../../e2e/helpers/i18n.js";

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("choosing a Knowledge record in the palette opens that record, not every record with the same title", async ({
  page,
  request,
}) => {
  for (const name of ["Palette Alpha", "Palette Beta"]) {
    const root = mkdtempSync(join(tmpdir(), "palette-fictional-"));
    roots.push(root);
    const created = await request.post("/api/projects", { data: { name, rootPath: root } });
    const project = (await created.json()) as { id: string };
    await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
    const saved = await request.post("/api/work/finalize", {
      data: {
        projectRoot: root,
        idempotencyKey: "palette-source",
        title: `Source of ${name}`,
        summary: "Fictional session.",
        changedFiles: ["src/a.ts"],
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      },
    });
    expect(saved.ok()).toBeTruthy();
    const knowledge = await request.post("/api/knowledge", {
      data: {
        projectRoot: root,
        idempotencyKey: "palette-rule",
        kind: "gotcha",
        title: "Same fictional title",
        body: `Body of ${name}`,
        appliesTo: ["src/a.ts"],
      },
    });
    expect(knowledge.ok()).toBeTruthy();
  }
  await page.goto("/dashboard");
  await page.getByRole("button", { name: textIn("zh-TW", "layout.searchSessionsKnowledgeOrJump") }).click();
  const palette = page.getByRole("dialog", { name: textIn("zh-TW", "common.searchOrJumpToA") });
  await palette.getByRole("combobox").fill("Same fictional title");
  await palette.getByRole("option", { name: /Palette Alpha/ }).click();
  const main = page.locator("main");
  await expect(main).toContainText("Body of Palette Alpha");
  await expect(main).not.toContainText("Body of Palette Beta");
});
