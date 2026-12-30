// The default Knowledge pages are stored under their Chinese titles; English shows them in English and stores nothing.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "@playwright/test";
import { saveKnowledgePageAfterReading, withAgentStore } from "./helpers/agent-store.js";
import { textIn } from "./helpers/i18n.js";

const STORED_TITLE = "架構與慣例";
const OWN_TITLE = "果園的陷阱";
const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

test("a default page is read in English and saved under the title it had", async ({ page, request }) => {
  const root = mkdtempSync(join(tmpdir(), "knowledge-page-words-fictional-"));
  roots.push(root);
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  const project = (await (
    await request.post("/api/projects", { data: { name: `Words ${tag}`, rootPath: root } })
  ).json()) as { id: string };
  await request.patch(`/api/projects/${project.id}`, { data: { status: "tracked" } });
  const write = (slug: string, title?: string) =>
    withAgentStore((store) => {
      store.requestKnowledgePageUpdate({ projectRoot: root, slug, title });
      const sections = [{ heading: "Moorings", content: "Two fictional lines.", sourceSessionIds: [] }];
      saveKnowledgePageAfterReading(store, { projectRoot: root, slug, idempotencyKey: `${tag}-${slug}`, sections });
    });
  write("architecture");
  write("pitfalls", OWN_TITLE);

  await page.addInitScript(() => localStorage.setItem("work-intelligence:locale", "en-US"));
  await page.goto(`/knowledge/pages?project=${project.id}`);
  const rows = page.getByTestId("knowledge-page-row");
  const name = textIn("en-US", "knowledge.defaultPages.architecture");
  await expect(rows.filter({ hasText: name })).toHaveCount(1);
  await expect(rows.filter({ hasText: textIn("en-US", "knowledge.defaultPages.inProgress") })).toHaveCount(1);
  await expect(rows.filter({ hasText: OWN_TITLE })).toHaveCount(1);

  await rows.filter({ hasText: name }).getByRole("button").click();
  const reader = page.getByTestId("knowledge-page-reader");
  await expect(reader.getByRole("heading", { name, level: 2 })).toBeVisible();

  await reader.getByRole("button", { name: textIn("en-US", "knowledge.editedByHand") }).click();
  const editor = page.getByRole("dialog", { name: textIn("en-US", "knowledge.editKnowledgePage") });
  const title = editor.getByLabel(textIn("en-US", "knowledge.title"), { exact: true });
  await expect(title).toHaveValue(STORED_TITLE);
  await editor.getByLabel(textIn("en-US", "common.body"), { exact: true }).fill("資料不足");
  await editor.getByRole("button", { name: textIn("en-US", "knowledge.saveNewVersion") }).click();
  await expect(reader).toContainText("資料不足");
  await expect(reader.getByRole("heading", { name, level: 2 })).toBeVisible();
  const stored = withAgentStore((store) => store.listKnowledgePages({ projectRoot: root }));
  expect(stored).toMatchObject({
    items: expect.arrayContaining([expect.objectContaining({ slug: "architecture", title: STORED_TITLE, version: 2 })]),
  });
});
