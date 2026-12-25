// #582: finding a Knowledge page by its text, and saying so when the page asked for is not there.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext } from "@playwright/test";
import { saveKnowledgePageAfterReading, withAgentStore } from "./helpers/agent-store.js";
import { textIn } from "./helpers/i18n.js";

type Section = { heading: string; content: string };

const roots: string[] = [];
test.afterAll(() => {
  for (const root of roots) rmSync(root, { recursive: true, force: true });
});

// Every name carries a run tag: browser projects and in-place retries share one server database.
function runTag(): string {
  return `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

async function seedProject(request: APIRequestContext, name: string) {
  const root = mkdtempSync(join(tmpdir(), "page-search-fictional-"));
  roots.push(root);
  const created = await request.post("/api/projects", { data: { name, rootPath: root } });
  const { id } = (await created.json()) as { id: string };
  expect((await request.patch(`/api/projects/${id}`, { data: { status: "tracked" } })).ok()).toBeTruthy();
  return { id, name, root };
}

function seedPage(root: string, title: string, sections: Section[]): string {
  return withAgentStore((store) => {
    store.requestKnowledgePageUpdate({ projectRoot: root, slug: "harbour-notes", title, question: "What is where?" });
    const saved = saveKnowledgePageAfterReading(store, {
      projectRoot: root,
      slug: "harbour-notes",
      idempotencyKey: `page-search-${title}`,
      sections: sections.map((section) => ({ ...section, sourceSessionIds: [] })),
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the fictional page to save.");
    return saved.page.id;
  });
}

test("a link to a page that is not in the list says so and leaves the address clean", async ({ page, request }) => {
  const tag = runTag();
  const here = await seedProject(request, `Harbour ${tag}`);
  const other = await seedProject(request, `Orchard ${tag}`);
  const pageId = seedPage(here.root, `Harbour notes ${tag}`, [{ heading: "Ropes", content: "Coil them." }]);
  const notice = page.getByText(textIn("zh-TW", "format.knowledgePageNotListed"));
  const panel = page.getByRole("dialog", { name: textIn("zh-TW", "common.knowledgePages") });

  for (const query of [`knowledgePage=missing-${tag}`, `project=${other.id}&knowledgePage=${pageId}`]) {
    await page.goto(`/knowledge/pages?${query}`);
    await expect(notice).toBeVisible();
    await expect(panel).toHaveCount(0);
    await expect(page).not.toHaveURL(/knowledgePage=/);
  }

  await page.goto(`/knowledge/pages?project=${here.id}&knowledgePage=${pageId}`);
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Ropes" })).toBeVisible();
  await expect(notice).toHaveCount(0);
});
