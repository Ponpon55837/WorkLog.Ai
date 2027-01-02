// Every dialog that edits typed text, and the synthetic records each of them opens on.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, type APIRequestContext, type Locator, type Page } from "@playwright/test";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { addPage, closeShop, openShop, send, type Shop } from "../click-a/shop.js";
import { tt } from "./i18n.js";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.js";

export const DAY = "2026-09-10";

export interface Editor {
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

export interface Seeded {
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

export const EDITORS: Editor[] = [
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

/** A shop holding one record for every editor. */
export async function openEditorShop(request: APIRequestContext): Promise<{ shop: Shop; seeded: Seeded }> {
  const shop = await openShop(request);
  const folder = makeTemporaryDirectory("editor-drafts-fictional-");
  const shed = join(folder, "shed");
  mkdirSync(shed);
  execFileSync("git", ["init", "--quiet", folder]);
  await send(request, "post", `${shop.server.url}/api/projects`, { name: "Harbour shed", rootPath: shed });
  return { shop, seeded: { ...(await seed(request, shop)), folder } };
}

export async function closeEditorShop(shop: Shop, seeded: Seeded | undefined): Promise<void> {
  await closeShop(shop);
  if (seeded) rmSync(seeded.folder, { recursive: true, force: true });
}

async function seed(request: APIRequestContext, shop: Shop): Promise<Omit<Seeded, "folder">> {
  const { server, root } = shop;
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
