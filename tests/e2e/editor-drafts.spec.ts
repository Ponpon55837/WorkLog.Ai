// Every editor of typed text, and every way out of it. Synthetic data only.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { addPage, closeShop, openShop, send, type Shop } from "./click-a/shop.js";
import { LANGUAGE_NAMES, textIn, tt } from "./helpers/i18n.js";

const TYPED = " typed by hand";
const DAY = "2026-09-10";

interface Editor {
  name: string;
  path: (seeded: Seeded) => string;
  /** Opens the editor of a page that is already loaded. */
  open: (page: Page) => Promise<void>;
  dialog: (page: Page) => Locator;
  field: (dialog: Locator) => Locator;
  save: (dialog: Locator, seeded: Seeded) => Promise<void>;
  /** Open above every page, so going to another one loses nothing. */
  overlay?: boolean;
  /** What a save leaves of the editor. */
  staysOpen?: boolean;
}

interface VueRoot {
  __vue_app__: { config: { globalProperties: { $router: { push: (path: string) => Promise<unknown> } } } };
}

interface Seeded {
  work: string;
  entry: string;
  page: string;
  folder: string;
}

const named = (key: Parameters<typeof tt>[0]) => (page: Page) => page.getByRole("dialog", { name: tt(key) });
const box = (key: Parameters<typeof tt>[0]) => (dialog: Locator) =>
  dialog.getByRole("textbox", { name: tt(key), exact: true });
const press = (key: Parameters<typeof tt>[0]) => (dialog: Locator) =>
  dialog.getByRole("button", { name: tt(key), exact: true }).click();

async function openProject(page: Page, name: string): Promise<void> {
  await page
    .getByRole("list", { name: tt("projects.projectList") })
    .getByRole("button", { name, exact: true })
    .click();
}

const EDITORS: Editor[] = [
  {
    name: "a work",
    overlay: true,
    path: ({ work }) => `/sessions?session=${work}`,
    open: (page) => page.getByRole("button", { name: tt("session.editSession") }).click(),
    dialog: named("session.editSession"),
    field: box("session.title"),
    save: press("common.saveChanges"),
  },
  {
    name: "a knowledge entry",
    overlay: true,
    path: ({ entry }) => `/knowledge/list?knowledge=${entry}`,
    open: (page) =>
      page
        .getByTestId("knowledge-reader")
        .getByRole("button", { name: tt("knowledge.edit"), exact: true })
        .click(),
    dialog: named("knowledge.editKnowledge"),
    field: box("knowledge.title"),
    save: press("common.saveChanges"),
  },
  {
    name: "a void reason",
    overlay: true,
    path: ({ work }) => `/sessions?session=${work}`,
    open: async (page) => {
      await page.getByRole("button", { name: tt("session.moreActions") }).click();
      await page.getByRole("menuitem", { name: tt("session.voidSession") }).click();
    },
    dialog: named("session.voidSession"),
    field: (dialog) => dialog.getByRole("textbox"),
    save: press("common.void"),
  },
  {
    name: "a knowledge candidate",
    path: () => "/knowledge/candidates",
    open: async (page) => {
      await page.getByTestId("knowledge-candidate-row").getByRole("button").click();
      await page
        .getByTestId("knowledge-candidate")
        .getByRole("button", { name: tt("knowledge.editAndAccept"), exact: true })
        .click();
    },
    dialog: named("knowledge.editAndAcceptKnowledgeCandidate"),
    field: box("knowledge.title"),
    save: press("knowledge.acceptAndAddToKnowledge"),
  },
  {
    name: "a knowledge page",
    path: ({ page }) => `/knowledge/pages?knowledgePage=${page}`,
    open: (page) =>
      page
        .getByTestId("knowledge-page-reader")
        .getByRole("button", { name: tt("knowledge.editedByHand") })
        .click(),
    dialog: named("knowledge.editKnowledgePage"),
    field: box("knowledge.title"),
    save: press("knowledge.saveNewVersion"),
  },
  {
    name: "a requested knowledge page",
    path: () => "/knowledge/pages",
    open: (page) => page.getByRole("button", { name: tt("knowledge.newPageRow") }).click(),
    dialog: named("knowledge.customKnowledgePage"),
    field: box("knowledge.title"),
    save: async (dialog) => {
      await dialog.getByLabel(tt("knowledge.slug")).fill("night-watch");
      await dialog.getByLabel(tt("knowledge.theQuestionThisPageAnswers")).fill("Who keeps watch?");
      await press("knowledge.createAndRequestWriting")(dialog);
    },
  },
  {
    name: "a report block",
    path: () => `/reports/overview?period=day&date=${DAY}`,
    open: async (page) => {
      await page
        .getByTestId("synthesis-block")
        .first()
        .getByRole("button", { name: tt("presentation.actions") })
        .click();
      await page.getByRole("menuitem", { name: tt("presentation.editText") }).click();
    },
    dialog: named("presentation.editTitle"),
    field: box("presentation.blockTitle"),
    save: press("common.saveChanges"),
  },
  {
    name: "a repository URL",
    path: () => "/projects",
    open: async (page) => {
      await openProject(page, "Harbour shop");
      await page.getByRole("button", { name: tt("projects.setRepositoryUrlLabel", { name: "Harbour shop" }) }).click();
    },
    dialog: named("projects.repositoryUrl"),
    field: (dialog) => dialog.getByRole("textbox"),
    save: async (dialog) => {
      await dialog.getByRole("textbox").fill("https://example.invalid/harbour/shop");
      await press("common.save")(dialog);
    },
  },
  {
    name: "a Git folder",
    staysOpen: true,
    path: () => "/projects",
    open: async (page) => {
      await openProject(page, "Harbour shed");
      await page.getByRole("button", { name: tt("projects.setGitSourceLabel", { name: "Harbour shed" }) }).click();
    },
    dialog: named("projects.gitSource"),
    field: (dialog) => dialog.getByRole("textbox"),
    save: async (dialog, { folder }) => {
      await dialog.getByRole("textbox").fill(folder);
      await press("projects.gitUseFolder")(dialog);
      await expect(dialog.getByRole("textbox")).toHaveValue("");
    },
  },
  {
    name: "a new project",
    path: () => "/projects",
    open: (page) =>
      page
        .getByRole("button", { name: tt("common.addProject") })
        .first()
        .click(),
    dialog: named("common.addProject"),
    field: (dialog) => dialog.getByLabel(tt("projects.projectName")),
    save: async (dialog, { folder }) => {
      await dialog.getByLabel(tt("projects.workspaceRoot")).fill(folder);
      await press("common.addProject")(dialog);
    },
  },
];

let shop: Shop;
let seeded: Seeded;

test.beforeEach(async ({ request }) => {
  shop = await openShop(request);
  const folder = mkdtempSync(join(tmpdir(), "editor-drafts-fictional-"));
  const shed = join(folder, "shed");
  mkdirSync(shed);
  execFileSync("git", ["init", "--quiet", folder]);
  await send(request, "post", `${shop.server.url}/api/projects`, { name: "Harbour shed", rootPath: shed });
  seeded = { ...(await seed(request, shop)), folder };
});

test.afterEach(async () => {
  await closeShop(shop);
  if (seeded) rmSync(seeded.folder, { recursive: true, force: true });
});

async function seed(request: APIRequestContext, { server, root }: Shop): Promise<Omit<Seeded, "folder">> {
  const { session } = await send<{ session: { id: string } }>(request, "post", `${server.url}/api/work/finalize`, {
    projectRoot: root,
    idempotencyKey: "door",
    title: "Paint the door",
    summary: "Two coats of blue.",
    completedAt: `${DAY}T04:00:00.000Z`,
    changedFiles: [],
    verification: { status: "passed" },
    workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
  });
  const work = session.id;
  const { knowledge } = await send<{ knowledge: { id: string } }>(request, "post", `${server.url}/api/knowledge`, {
    projectRoot: root,
    idempotencyKey: "gate",
    kind: "gotcha",
    title: "Gate",
    body: "Opens at dawn.",
  });
  const page = addPage(shop, "notes", [{ heading: "Ropes", content: "By the gate.", sourceSessionIds: [work] }]);
  const asked = await send<{ request: { id: string } }>(
    request,
    "post",
    `${server.url}/api/reports/synthesis-requests`,
    { period: "day", date: DAY },
  );
  await request.get(`${server.url}/api/reports/synthesis-requests/${asked.request.id}/context`);
  await send(request, "post", `${server.url}/api/reports/summaries`, {
    requestId: asked.request.id,
    title: "A day at the shop",
    executiveSummary: "The door is blue.",
    themes: [{ title: "Paint", detail: "Two coats.", sourceSessionIds: [work] }],
    highlights: [],
    verification: [],
    risks: [],
    decisions: [],
    nextSteps: [],
    sourceSessionIds: [work],
    generatedByAgent: "fixture",
    promptVersion: "fixture-v1",
  });
  submitCandidate(shop, work);
  return { work, entry: knowledge.id, page };
}

/** As an Agent proposes it; no REST route does. */
function submitCandidate({ server, root }: Shop, sourceSessionId: string): void {
  const store = new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });
  try {
    store.requestKnowledgeCandidates(root);
    const context = store.getKnowledgeCandidateContext({ projectRoot: root });
    if (context.outcome !== "knowledge_candidate_context") throw new Error(context.outcome);
    store.submitKnowledgeCandidates({
      requestId: context.request.id!,
      candidates: [
        { sourceSessionId, kind: "gotcha", title: "Hinge", body: "Oil it in spring.", rationale: "It squeaks." },
      ],
    });
  } finally {
    store.close();
  }
}

const question = (page: Page): Locator => page.getByRole("dialog", { name: tt("presentation.discard") });

async function answer(page: Page, key: "presentation.keepEditing" | "presentation.discardButton"): Promise<void> {
  await question(page)
    .getByRole("button", { name: tt(key) })
    .click();
  await expect(question(page)).toBeHidden();
}

/** Loads the editor's page by a link inside the App, so that Back and Forward stay inside it. */
async function start(page: Page, editor: Editor): Promise<void> {
  await page.goto(`${shop.server.url}${editor.path(seeded)}`);
  await page.getByTestId("nav-dashboard").click();
  await expect(page).toHaveURL(/\/dashboard/);
  await page.goBack();
  await expect(page).not.toHaveURL(/\/dashboard/);
}

/** Keys, not `fill`: a browser warns of a reload only on a page its user has touched. */
async function type(page: Page, editor: Editor): Promise<Locator> {
  const field = editor.field(editor.dialog(page));
  await field.click();
  await page.keyboard.press("End");
  await field.pressSequentially(TYPED);
  return field;
}

/** Whether a reload is stopped for the user to answer. One that is stays on the page. */
async function reloadWarns(page: Page): Promise<boolean> {
  const warned = page.waitForEvent("dialog").then(async (dialog) => {
    expect(dialog.type()).toBe("beforeunload");
    await dialog.dismiss();
    return true;
  });
  const loaded = page.waitForEvent("domcontentloaded").then(() => false);
  await page.evaluate(() => void setTimeout(() => location.reload(), 0));
  const result = await Promise.race([warned, loaded]);
  (result ? loaded : warned).catch(() => undefined);
  return result;
}

async function chooseLanguage(page: Page, from: "zh-TW" | "en-US", to: "zh-TW" | "en-US"): Promise<void> {
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: textIn(from, "common.searchOrJumpToA") });
  await palette.getByRole("combobox").fill("language");
  await palette
    .getByRole("option", { name: textIn(from, "palette.language", { language: LANGUAGE_NAMES[to] }) })
    .click();
}

const CLOSES: [string, (page: Page, dialog: Locator) => Promise<void>][] = [
  ["Esc", (page) => page.keyboard.press("Escape")],
  ["the close button", (_page, dialog) => dialog.getByRole("button", { name: tt("ui.closeDialog") }).click()],
  ["the backdrop", (page) => page.mouse.click(5, 300)],
];

for (const editor of EDITORS) {
  test.describe(editor.name, () => {
    test("closes without a question while nothing was typed", async ({ page }) => {
      await start(page, editor);
      const dialog = editor.dialog(page);
      for (const [name, close] of CLOSES) {
        await editor.open(page);
        await expect(editor.field(dialog), name).toBeVisible();
        await close(page, dialog);
        await expect(dialog, name).toBeHidden();
        await expect(question(page), name).toBeHidden();
      }
      await editor.open(page);
      await editor.field(dialog).click();
      expect(await reloadWarns(page)).toBe(false);
    });

    test("asks before Esc, its close button, the backdrop and another language drop a draft", async ({ page }) => {
      await start(page, editor);
      await editor.open(page);
      const dialog = editor.dialog(page);
      const field = await type(page, editor);
      const draft = await field.inputValue();
      expect(draft).toContain(TYPED.trim());
      for (const [name, close] of CLOSES) {
        await close(page, dialog);
        await expect(question(page), name).toBeVisible();
        await answer(page, "presentation.keepEditing");
        await expect(field, name).toHaveValue(draft);
      }
      await chooseLanguage(page, "zh-TW", "en-US");
      await expect(question(page)).toBeVisible();
      await answer(page, "presentation.keepEditing");
      await expect(field).toHaveValue(draft);

      await chooseLanguage(page, "zh-TW", "en-US");
      await answer(page, "presentation.discardButton");
      await expect(page.getByTestId("nav-knowledge")).toContainText(textIn("en-US", "nav.knowledge"));
      await expect(page.getByRole("dialog")).toHaveCount(0);
      // Nothing is left to ask about.
      await chooseLanguage(page, "en-US", "zh-TW");
      await expect(page.getByTestId("nav-knowledge")).toContainText(tt("nav.knowledge"));
      expect(await reloadWarns(page)).toBe(false);
    });

    test("keeps a draft through a reload and another page", async ({ page }) => {
      await start(page, editor);
      const here = page.url();
      await editor.open(page);
      const field = await type(page, editor);
      const draft = await field.inputValue();
      expect(await reloadWarns(page)).toBe(true);
      await expect(field).toHaveValue(draft);

      await page.goForward();
      if (editor.overlay) {
        await expect(page).toHaveURL(/\/dashboard/);
        await expect(question(page)).toBeHidden();
        await expect(field).toHaveValue(draft);
        return;
      }
      await expect(question(page)).toBeVisible();
      await answer(page, "presentation.keepEditing");
      await expect(field).toHaveValue(draft);
      await expect(page).toHaveURL(here);
      await page.goForward();
      await answer(page, "presentation.discardButton");
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(editor.dialog(page)).toBeHidden();
      expect(await reloadWarns(page)).toBe(false);
    });

    test("has nothing to ask once saved", async ({ page }) => {
      await start(page, editor);
      await editor.open(page);
      const dialog = editor.dialog(page);
      await type(page, editor);
      await editor.save(dialog, seeded);
      if (editor.staysOpen) await expect(dialog).toBeVisible();
      else await expect(dialog).toBeHidden();
      expect(await reloadWarns(page)).toBe(false);
      await page.getByTestId("nav-dashboard").click();
      await expect(page).toHaveURL(/\/dashboard/);
      await expect(question(page)).toBeHidden();
    });
  });
}

test("a link in the void dialog asks for the reason before it leaves", async ({ page, context }) => {
  const editor = EDITORS.find(({ name }) => name === "a void reason")!;
  await start(page, editor);
  const here = page.url();
  await editor.open(page);
  const dialog = editor.dialog(page);
  const field = await type(page, editor);
  await dialog
    .locator("summary")
    .filter({ hasText: tt("session.voidImpactShowList") })
    .click();
  const link = dialog.getByRole("link", { name: "notes" });

  const opened = context.waitForEvent("page");
  await link.click({ modifiers: ["ControlOrMeta"] });
  await (await opened).close();
  await expect(question(page)).toBeHidden();

  await link.click();
  await answer(page, "presentation.keepEditing");
  await expect(field).toHaveValue(TYPED);
  await expect(page).toHaveURL(here);

  await link.click();
  await answer(page, "presentation.discardButton");
  await expect(page).toHaveURL(new RegExp(`knowledgePage=${seeded.page}`));
  await expect(dialog).toBeHidden();
});

test("a report block draft is asked for when the report turns to another day", async ({ page }) => {
  const editor = EDITORS.find(({ name }) => name === "a report block")!;
  await page.goto(`${shop.server.url}${editor.path(seeded).replace(DAY, "2026-09-09")}`);
  await expect(page.getByTestId("nav-reports")).toBeVisible();
  // The page's own arrows replace the address; a link, as from the heatmap, leaves the day before in the history.
  await page.evaluate(
    (path) =>
      (document.querySelector("#app") as unknown as VueRoot).__vue_app__.config.globalProperties.$router.push(path),
    editor.path(seeded),
  );
  await editor.open(page);
  const field = await type(page, editor);
  await page.goBack();
  await answer(page, "presentation.keepEditing");
  await expect(field).toHaveValue(`Paint${TYPED}`);
  await page.goBack();
  await answer(page, "presentation.discardButton");
  await expect(page).toHaveURL(/2026-09-09/);
});
