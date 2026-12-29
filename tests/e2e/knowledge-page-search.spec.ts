// #582: finding a Knowledge page by its text, and saying so when the page asked for is not there.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Page } from "@playwright/test";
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
  const finalized = await request.post("/api/work/finalize", {
    data: {
      projectRoot: root,
      idempotencyKey: `page-search-source-${id}`,
      title: `Source for ${name}`,
      summary: "Fictional session.",
      // Older than other specs' Sessions, so this one never reaches the top of shared lists.
      completedAt: "2024-01-15T00:00:00.000Z",
      changedFiles: [],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
    },
  });
  expect(finalized.ok(), await finalized.text()).toBeTruthy();
  const sourceId = ((await finalized.json()) as { session: { id: string } }).session.id;
  return { id, name, root, sourceId };
}

function seedPage(
  { root, sourceId }: { root: string; sourceId: string },
  title: string,
  sections: Section[],
  slug = "harbour-notes",
): string {
  return withAgentStore((store) => {
    store.requestKnowledgePageUpdate({ projectRoot: root, slug, title, question: "What is where?" });
    const saved = saveKnowledgePageAfterReading(store, {
      projectRoot: root,
      slug,
      idempotencyKey: `page-search-${title}-${sections.length}`,
      sections: sections.map((section) => ({ ...section, sourceSessionIds: [sourceId] })),
    });
    if (saved.outcome !== "knowledge_page_saved") throw new Error("Expected the fictional page to save.");
    return saved.page.id;
  });
}

test("a link to a page that is not in the list says so and leaves the address clean", async ({ page, request }) => {
  const tag = runTag();
  const here = await seedProject(request, `Harbour ${tag}`);
  const other = await seedProject(request, `Orchard ${tag}`);
  const pageId = seedPage(here, `Harbour notes ${tag}`, [{ heading: "Ropes", content: "Coil them." }]);
  const reason = textIn("zh-TW", "format.knowledgePageNotListed");
  const notice = page.locator(".ui-toast-host").getByText(reason);
  const panel = page.getByTestId("knowledge-page-reader");

  for (const query of [`knowledgePage=missing-${tag}`, `project=${other.id}&knowledgePage=${pageId}`]) {
    await page.goto(`/knowledge/pages?${query}`);
    await expect(notice).toBeVisible();
    // #630: no page stands in for the one the link could not reach; the reader says why.
    await expect(page.locator(".ui-empty", { hasText: reason })).toBeVisible();
    await expect(panel).toHaveCount(0);
    await expect(page).not.toHaveURL(/knowledgePage=/);
  }

  await page.goto(`/knowledge/pages?project=${here.id}&knowledgePage=${pageId}`);
  await expect(panel).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Ropes" })).toBeVisible();
  await expect(notice).toHaveCount(0);
});

// Long enough that the sections after the first two are below the fold.
function harbourSections(word: string): Section[] {
  const filler = Array.from({ length: 12 }, (_, line) => `- Routine mooring note ${line + 1}`).join("\n");
  return [
    ...["Ropes", "Fenders", "Lights", "Radio"].map((heading) => ({ heading, content: filler })),
    { heading: "Winter", content: `${filler}\n- Drain the ${word} before the first frost. 冬季要排空淡水艙。` },
    { heading: "Summer", content: filler },
  ];
}

async function searchFromKeyboard(page: Page, term: string) {
  await page.keyboard.press("Control+k");
  const palette = page.getByRole("dialog", { name: textIn("zh-TW", "common.searchOrJumpToA") });
  await palette.getByRole("combobox").fill(term);
  return palette;
}

test("a word found only in a page's text opens that section from the keyboard", async ({ page, request }) => {
  const tag = runTag();
  const project = await seedProject(request, `Harbour ${tag}`);
  const word = `bilgepump${tag}`;
  seedPage(project, `Harbour notes ${tag}`, harbourSections(word));
  const panel = page.getByTestId("knowledge-page-reader");
  const heading = panel.getByRole("heading", { name: "Winter" });
  await page.goto("/dashboard");
  await expect(
    page.getByRole("button", { name: textIn("zh-TW", "layout.searchSessionsKnowledgeOrJump") }),
  ).toBeVisible();

  for (const term of [word, "淡水艙"]) {
    const palette = await searchFromKeyboard(page, term);
    const row = palette.getByRole("option", { name: new RegExp(`Harbour notes ${tag} › Winter`) });
    await expect(row).toBeVisible();
    await expect(row).toContainText(project.name);
    await expect(row).toContainText(term);
    // Nothing else has this text, so the page's row is the selected one.
    if (term === word) await expect(row).toHaveAttribute("aria-selected", "true");
    else await row.hover();
    await page.keyboard.press("Enter");

    await expect(palette).toHaveCount(0);
    await expect(heading).toBeFocused();
    await expect(heading).toBeInViewport();
    await expect(page).toHaveURL(new RegExp(`/knowledge/pages\\?.*project=${project.id}`));
    // Design change: the page stays in the reader; the next search opens its section again.
  }
});

test("the menu says how many pages and sections it left out, and which page has a source to check", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const project = await seedProject(request, `Harbour ${tag}`);
  const voided = await seedProject(request, `Orchard ${tag}`);
  const word = `bilgepump${tag}`;
  const sections = (count: number) =>
    ["Ropes", "Lights", "Winter"].slice(0, count).map((heading) => ({ heading, content: `Check the ${word}.` }));
  const row = (n: number, heading: string) => new RegExp(`Notes ${n} ${tag} › ${heading}`);
  const moreSections = textIn("zh-TW", "palette.moreSections", { count: 1 });
  const morePages = textIn("zh-TW", "palette.moreKnowledgePages", { count: 1 });
  const mark = textIn("zh-TW", "knowledge.sourcesNeedChecking");
  for (const n of [1, 2, 3, 4]) seedPage(project, `Notes ${n} ${tag}`, sections(2), `notes-${n}`);
  seedPage(voided, `Notes 5 ${tag}`, sections(2), "notes-5");

  // Five pages of two sections: all of it is listed, so nothing is said to be missing.
  await page.goto("/dashboard");
  await expect(
    page.getByRole("button", { name: textIn("zh-TW", "layout.searchSessionsKnowledgeOrJump") }),
  ).toBeVisible();
  const palette = await searchFromKeyboard(page, word);
  const options = palette.getByRole("option");
  await expect(options).toHaveCount(10);
  await expect(palette.getByRole("status")).toHaveCount(0);
  await expect(palette.getByText(moreSections)).toHaveCount(0);
  await expect(palette.getByText(mark)).toHaveCount(0);
  await page.keyboard.press("Escape");

  // Six pages of three sections, one of them citing work that is void by now.
  for (const n of [1, 2, 3, 4]) seedPage(project, `Notes ${n} ${tag}`, sections(3), `notes-${n}`);
  seedPage(project, `Notes 6 ${tag}`, sections(3), "notes-6");
  seedPage(voided, `Notes 5 ${tag}`, sections(3), "notes-5");
  const result = await request.patch(`/api/sessions/${voided.sourceId}/void`, {
    data: { voided: true, reason: "Recorded twice." },
  });
  expect(result.ok(), await result.text()).toBeTruthy();
  await page.reload();
  await searchFromKeyboard(page, word);
  await expect(options).toHaveCount(10);
  await expect(palette.getByRole("status")).toHaveText([morePages]);
  await expect(palette.getByText(moreSections, { exact: true })).toHaveCount(5);
  await expect(palette.getByText(mark, { exact: true })).toHaveCount(1);
  await expect(palette.getByRole("option", { name: row(5, "Ropes") })).toContainText(mark);
  await expect(palette.getByRole("option", { name: row(5, "Lights") })).toContainText(moreSections);

  // A phone has no room beside the title: every part of the row stays inside the menu.
  await page.setViewportSize({ width: 390, height: 844 });
  const overflowing = await options.evaluateAll(
    (rows) => rows.filter((row) => row.scrollWidth > row.clientWidth).length,
  );
  expect(overflowing).toBe(0);
});

test("a page that changed after the search opens where its section is now, or says why it cannot", async ({
  page,
  request,
}) => {
  const tag = runTag();
  const project = await seedProject(request, `Harbour ${tag}`);
  const word = `bilgepump${tag}`;
  const sections = harbourSections(word);
  const pageId = seedPage(project, `Harbour notes ${tag}`, sections);
  const panel = page.getByTestId("knowledge-page-reader");
  const rowName = new RegExp(`Harbour notes ${tag} › Winter`);
  const save = async (next: Section[]) => {
    const saved = await request.patch(`/api/knowledge-pages/${pageId}`, {
      data: { sections: next.map((section) => ({ ...section, sourceSessionIds: [project.sourceId] })) },
    });
    expect(saved.ok(), await saved.text()).toBeTruthy();
  };
  const listed = async () => {
    const palette = await searchFromKeyboard(page, word);
    await expect(palette.getByRole("option", { name: rowName })).toHaveAttribute("aria-selected", "true");
    return palette;
  };
  const winter = sections[4]!;
  const others = sections.filter((section) => section !== winter);

  await page.goto("/dashboard");
  await expect(
    page.getByRole("button", { name: textIn("zh-TW", "layout.searchSessionsKnowledgeOrJump") }),
  ).toBeVisible();

  // Moved: the section is found again by its heading.
  await listed();
  await save([winter, ...others]);
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("heading", { name: "Winter" })).toBeFocused();
  await expect(panel.getByRole("heading", { level: 3 }).first()).toHaveText("Winter");
  await page.keyboard.press("Escape");

  // Renamed: the page opens at the top, with a notice.
  await listed();
  await save([...others, { heading: "Cold season", content: winter.content }]);
  await page.keyboard.press("Enter");
  await expect(page.getByText(textIn("zh-TW", "format.knowledgePageSectionMoved"))).toBeVisible();
  await expect(panel.getByRole("heading", { name: "Ropes" })).toBeInViewport();
  await page.keyboard.press("Escape");

  // Paused: the project's pages are no longer listed.
  await save(sections);
  await page.reload();
  await listed();
  expect((await request.patch(`/api/projects/${project.id}`, { data: { status: "paused" } })).ok()).toBeTruthy();
  await page.keyboard.press("Enter");
  const gone = textIn("zh-TW", "format.knowledgePageGone");
  await expect(page.locator(".ui-toast-host").getByText(gone)).toBeVisible();
  // #630: no page of the list stands in for the one that is gone.
  await expect(page.locator(".ui-empty", { hasText: gone })).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(page).not.toHaveURL(/knowledgePage=/);
});
