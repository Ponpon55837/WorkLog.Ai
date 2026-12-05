// #630: a Knowledge result of the command palette opens that one record by id and project, not every record with its title.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { textIn } from "./helpers/i18n.js";

type Seeded = { id: string; root: string; knowledgeId: string };

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Every name carries a run tag: browser projects and in-place retries share one server database.
async function seedSameTitle(request: APIRequestContext, name: string, title: string): Promise<Seeded> {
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
      title,
      body: `Body of ${name}`,
      appliesTo: ["src/a.ts"],
    },
  });
  expect(knowledge.ok()).toBeTruthy();
  const { knowledge: record } = (await knowledge.json()) as { knowledge: { id: string } };
  return { id: project.id, root, knowledgeId: record.id };
}

test("choosing a Knowledge record in the palette opens that record, not every record with the same title @cross-browser", async ({
  page,
  request,
}) => {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const title = `Same fictional title ${tag}`;
  for (const name of [`Palette Alpha ${tag}`, `Palette Beta ${tag}`]) await seedSameTitle(request, name, title);
  await page.goto("/dashboard");
  await page.getByRole("button", { name: textIn("zh-TW", "layout.searchSessionsKnowledgeOrJump") }).click();
  const palette = page.getByRole("dialog", { name: textIn("zh-TW", "common.searchOrJumpToA") });
  await palette.getByRole("combobox").fill(title);
  await palette.getByRole("option", { name: new RegExp(`Palette Alpha ${tag}`) }).click();
  const main = page.locator("main");
  await expect(main).toContainText(`Body of Palette Alpha ${tag}`);
  await expect(main).not.toContainText(`Body of Palette Beta ${tag}`);
});

test("a link to an archived Knowledge says it is archived and opens only that record @cross-browser", async ({
  page,
  request,
}) => {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const title = `Archived fictional title ${tag}`;
  const alpha = await seedSameTitle(request, `Archive Alpha ${tag}`, title);
  await seedSameTitle(request, `Archive Beta ${tag}`, title);
  const archived = await request.patch(`/api/knowledge/${alpha.knowledgeId}`, {
    data: { projectRoot: alpha.root, status: "archived" },
  });
  expect(archived.ok()).toBeTruthy();

  await page.goto(`/knowledge/list?project=${alpha.id}&knowledge=${alpha.knowledgeId}`);
  const history = page.getByRole("dialog", { name: textIn("zh-TW", "knowledge.knowledgeChangeHistory") });
  await expect(history.getByText(textIn("zh-TW", "knowledge.knowledgeIsArchived"))).toBeVisible();
  await expect(history).toContainText(`Body of Archive Alpha ${tag}`);
  await expect(page.locator("main")).not.toContainText(`Body of Archive Beta ${tag}`);
});
