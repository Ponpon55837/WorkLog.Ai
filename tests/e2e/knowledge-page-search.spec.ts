// #582: finding a Knowledge page by its text, and saying so when the page asked for is not there.
import { rmSync } from "node:fs";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { saveKnowledgePageAfterReading, withAgentStore } from "./helpers/agent-store.js";
import { textIn } from "./helpers/i18n.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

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
  const root = makeTemporaryDirectory("page-search-fictional-");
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

/** Lets the requests whose address matches through until it is shut, then keeps them from the server until it opens. */
async function gateRequests(page: Page, address: RegExp) {
  let held = 0;
  let passing = 0;
  let isShut = false;
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  await page.route(address, async (route) => {
    // The App may cancel a request meanwhile, and then nobody waits for its answer.
    const cancelled = () => undefined;
    if (isShut) {
      held += 1;
      await opened;
      return route.continue().catch(cancelled);
    }
    passing += 1;
    await route
      .fetch()
      .then((response) => route.fulfill({ response }))
      .catch(cancelled);
    passing -= 1;
  });
  return {
    held: () => held,
    open,
    /** Returns once what was let through has its answer: one on its way could still bring what is written next. */
    shut: async () => {
      isShut = true;
      await expect.poll(() => passing).toBe(0);
    },
  };
}

/** A tracked project with one page whose Winter section alone holds the word searched for, and the steps of the tests. */
async function seedHarbour(page: Page, request: APIRequestContext) {
  const tag = runTag();
  const project = await seedProject(request, `Harbour ${tag}`);
  const word = `bilgepump${tag}`;
  const sections = harbourSections(word);
  const pageId = seedPage(project, `Harbour notes ${tag}`, sections);
  const winter = sections[4]!;
  /** The same section with another word in the line that is found, which says that a row is the new one. */
  const checked = { ...winter, content: winter.content.replace("first frost", "second frost") };
  const others = sections.filter((section) => section !== winter);
  const save = async (next: Section[]) => {
    const saved = await request.patch(`/api/knowledge-pages/${pageId}`, {
      data: { sections: next.map((section) => ({ ...section, sourceSessionIds: [project.sourceId] })) },
    });
    expect(saved.ok(), await saved.text()).toBeTruthy();
  };
  const pause = async () => {
    const paused = await request.patch(`/api/projects/${project.id}`, { data: { status: "paused" } });
    expect(paused.ok()).toBeTruthy();
  };
  const row = (palette: Locator, heading: string) =>
    palette.getByRole("option", { name: new RegExp(`Harbour notes ${tag} › ${heading}`) });
  const listed = async (heading = "Winter") => {
    const palette = await searchFromKeyboard(page, word);
    await expect(row(palette, heading)).toHaveAttribute("aria-selected", "true");
    return palette;
  };
  const openDashboard = async () => {
    await page.goto("/dashboard");
    await expect(
      page.getByRole("button", { name: textIn("zh-TW", "layout.searchSessionsKnowledgeOrJump") }),
    ).toBeVisible();
  };
  return { word, sections, winter, checked, others, save, pause, row, listed, openDashboard };
}

test("a page that changed after the search opens where its section is now, or says why it cannot", async ({
  page,
  request,
}) => {
  // No change is announced, so the menu still lists the page as it was found when Enter is pressed.
  await page.addInitScript(() => {
    window.EventSource = class extends EventTarget {
      close(): void {}
    } as unknown as typeof EventSource;
  });
  const { sections, winter, others, save, pause, listed, openDashboard } = await seedHarbour(page, request);
  const panel = page.getByTestId("knowledge-page-reader");
  await openDashboard();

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
  await pause();
  await page.keyboard.press("Enter");
  const gone = textIn("zh-TW", "format.knowledgePageGone");
  await expect(page.locator(".ui-toast-host").getByText(gone)).toBeVisible();
  // #630: no page of the list stands in for the one that is gone.
  await expect(page.locator(".ui-empty", { hasText: gone })).toBeVisible();
  await expect(panel).toHaveCount(0);
  await expect(page).not.toHaveURL(/knowledgePage=/);
});

test("the open menu follows a page that changes, and Enter opens the section it then lists", async ({
  page,
  request,
}) => {
  const { winter, checked, others, save, pause, row, listed, openDashboard } = await seedHarbour(page, request);
  const panel = page.getByTestId("knowledge-page-reader");
  const moved = page.getByText(textIn("zh-TW", "format.knowledgePageSectionMoved"));
  await openDashboard();

  // Moved.
  let palette = await listed();
  await save([checked, ...others]);
  await expect(row(palette, "Winter")).toContainText("second frost");
  await expect(row(palette, "Winter")).toHaveAttribute("aria-selected", "true");
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("heading", { name: "Winter" })).toBeFocused();
  await expect(panel.getByRole("heading", { level: 3 }).first()).toHaveText("Winter");

  // Renamed: the row says the new name, so the section opens and there is nothing to explain.
  palette = await listed();
  await save([...others, { heading: "Cold season", content: winter.content }]);
  await expect(row(palette, "Cold season")).toHaveAttribute("aria-selected", "true");
  // The page open behind the menu is read again too, and the key comes after that; the next test is for before.
  await expect(panel.getByRole("heading", { name: "Cold season" })).toBeVisible();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("heading", { name: "Cold season" })).toBeFocused();
  await expect(moved).toHaveCount(0);

  // Paused: the row goes and the menu says so; Enter has nothing to open and leaves the menu as it is.
  palette = await listed("Cold season");
  await pause();
  await expect(palette.getByRole("status")).toHaveText(textIn("zh-TW", "palette.noMatchingItems"));
  await expect(palette.getByRole("option")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(palette).toBeVisible();
});

test("Enter opens the section when the version is read again before the list of pages", async ({ page, request }) => {
  const { winter, others, save, row, listed, openDashboard } = await seedHarbour(page, request);
  const panel = page.getByTestId("knowledge-page-reader");
  const lists = await gateRequests(page, /\/api\/knowledge-pages\?/);
  const shown = await gateRequests(page, /\/api\/knowledge-pages\/[^/]+\/versions\/[^/?]+/);
  await openDashboard();
  await listed();
  await page.keyboard.press("Enter");
  await expect(panel.getByRole("heading", { name: "Winter" })).toBeFocused();
  const palette = await listed();

  await lists.shut();
  await shown.shut();
  await save([...others, { heading: "Cold season", content: winter.content }]);
  await expect(row(palette, "Cold season")).toHaveAttribute("aria-selected", "true");
  await expect.poll(lists.held).toBeGreaterThan(0);
  await expect.poll(shown.held).toBeGreaterThan(0);
  // Compared and not counted from 1: what other tests write at the same time is announced here too.
  const beforeEnter = lists.held();
  await page.keyboard.press("Enter");
  await expect.poll(lists.held).toBeGreaterThan(beforeEnter);

  // The version says it is no longer the newest, so the list is asked for again in the place of the read before it.
  const beforeVersion = lists.held();
  shown.open();
  await expect.poll(lists.held).toBeGreaterThan(beforeVersion);
  lists.open();

  await expect(panel.getByRole("heading", { name: "Cold season" })).toBeFocused();
  await expect(page.getByText(textIn("zh-TW", "format.knowledgePageSectionMoved"))).toHaveCount(0);
});

for (const change of ["a section is put first", "the two trade places"]) {
  test(`the section chosen with the arrows is the one Enter opens after ${change}`, async ({ page, request }) => {
    const { word, winter, checked, others, save, row, listed, openDashboard } = await seedHarbour(page, request);
    const panel = page.getByTestId("knowledge-page-reader");
    const rest = others.filter(({ heading }) => heading !== "Fenders");
    const fenders = { heading: "Fenders", content: `The ${word} hangs beside the fenders.` };
    await save([fenders, winter, ...rest]);
    await openDashboard();
    const palette = await listed("Fenders");
    await page.keyboard.press("ArrowDown");
    await expect(row(palette, "Winter")).toHaveAttribute("aria-selected", "true");

    await save(
      change === "the two trade places"
        ? [checked, fenders, ...rest]
        : [{ heading: "Anchors", content: "Two, on the quay." }, fenders, checked, ...rest],
    );
    await expect(row(palette, "Winter")).toContainText("second frost");
    await expect(row(palette, "Winter")).toHaveAttribute("aria-selected", "true");
    await page.keyboard.press("Enter");

    await expect(panel.getByRole("heading", { name: "Winter" })).toBeFocused();
  });
}
