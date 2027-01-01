// Choosing the projects of a JSON export on the backup page. Servers of its own: it adds and deletes projects.
import { mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import AxeBuilder from "@axe-core/playwright";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  PROJECT_DATA_CARRIED_TABLES,
  type ProjectDataExport,
  type ProjectDataProjectCounts,
} from "../../packages/core/dist/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { textIn, tt } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";
import { scrollVirtualListToRow } from "./helpers/virtual-list.js";

type Made = { id: string; name: string; session: string };

const names = ["Orchard Web", "Greenhouse", "Trail Map", "Recipe Box"];
let source: OwnServer | undefined;
let made: Made[] = [];

function withStore<T>(server: OwnServer, task: (store: WorkIntelligenceStore) => T): T {
  const store = new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });
  try {
    return task(store);
  } finally {
    store.close();
  }
}

/** A project with `sessions` Sessions and one Knowledge record. */
function addProject(store: WorkIntelligenceStore, folder: string, name: string, sessions: number): Made {
  const projectRoot = join(folder, name.replaceAll(" ", "-"));
  mkdirSync(projectRoot, { recursive: true });
  const { id } = store.addProject(name, projectRoot);
  store.updateProject(id, { status: "tracked" });
  const ids = Array.from({ length: sessions }, (_, index) => {
    const work = store.finalizeSession({
      projectRoot,
      idempotencyKey: `${name}-${index}`,
      title: `${name} ${index}`,
      summary: "Synthetic.",
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [{ text: `Choice in ${name}`, origin: "agent_autonomous" }],
        verification: [],
        nextSteps: [],
      },
    });
    if (work.outcome !== "finalized") throw new Error("Expected a Session.");
    return work.session.id;
  });
  const known = store.recordKnowledge(
    {
      projectRoot,
      sessionId: ids[0]!,
      idempotencyKey: `${name}-knowledge`,
      kind: "pattern",
      title: `${name} knowledge`,
      body: "Synthetic.",
    },
    "agent",
  );
  if (known.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
  return { id, name, session: ids[0]! };
}

const box = (page: Page) => page.getByTestId("project-export");
const tick = (page: Page, name: string) => box(page).getByRole("checkbox", { name, exact: true });
const all = (page: Page) => tick(page, tt("projectExport.selectAllLabel"));
const exportButton = (page: Page, count: number) =>
  box(page).getByRole("button", { name: count ? tt("projectExport.export", { count }) : tt("common.export") });
const contents = (sessions: number, knowledge: number, pages: number) =>
  [
    tt("projectExport.sessions", { count: sessions }),
    tt("projectExport.knowledge", { count: knowledge }),
    tt("projectExport.pages", { count: pages }),
  ].join(tt("common.listSeparator"));

async function open(page: Page, server = source!): Promise<void> {
  await page.goto(`${server.url}/projects/backup`);
  await expect(box(page).getByRole("heading", { name: tt("projectExport.title") })).toBeVisible();
}

async function countsOf(server: OwnServer): Promise<ProjectDataProjectCounts[]> {
  const answer = (await (await fetch(`${server.url}/api/export/projects`)).json()) as {
    projects: ProjectDataProjectCounts[];
  };
  return answer.projects;
}

/** Answers for `count` projects that exist nowhere: the page's own layout, whatever the database holds. */
async function pretendProjects(page: Page, count: number, name: (index: number) => string): Promise<string[]> {
  const ids = Array.from({ length: count }, (_, index) => `fictional-${String(index).padStart(3, "0")}`);
  const createdAt = "2026-09-01T00:00:00.000Z";
  await page.route("**/api/events", () => undefined);
  await page.route("**/api/projects", (route) =>
    route.fulfill({
      json: ids.map((id, index) => ({
        id,
        name: name(index),
        rootPath: `/synthetic/${id}`,
        status: index % 5 === 4 ? "paused" : "tracked",
        createdAt,
        updatedAt: createdAt,
        folderStatus: "found",
        gitSource: { state: "own", followWorktrees: false },
      })),
    }),
  );
  await page.route("**/api/export/projects", (route) =>
    route.fulfill({
      json: { projects: ids.map((projectId) => ({ projectId, sessions: 12, knowledge: 3, knowledgePages: 1 })) },
    }),
  );
  await page.route("**/api/export/preview", (route) => {
    const { projectIds } = route.request().postDataJSON() as { projectIds: string[] };
    const left = ids.filter((id) => !projectIds.includes(id)).slice(0, 3);
    return route.fulfill({
      json: {
        projectIds,
        counts: { sessions: projectIds.length * 12, knowledge: projectIds.length * 3, knowledgePages: 1 },
        linksLeftOut: left.map((projectId) => ({ projectId, links: 2 })),
        editedReports: 1,
        unreadableCells: 0,
      },
    });
  });
  return ids;
}

async function expectInsidePage(page: Page): Promise<void> {
  const wider = await page.evaluate(() =>
    [document.documentElement, document.querySelector(".workbench__reader")!].map(
      (element) => element.scrollWidth - element.clientWidth,
    ),
  );
  for (const width of wider) expect(width).toBeLessThanOrEqual(1);
}

const isFocused = (locator: Locator) => expect(locator).toBeFocused();

test.beforeAll(async () => {
  source = await startOwnServer("project-export");
  const { database } = source;
  made = withStore(source, (store) => {
    const projects = names.map((name, index) => addProject(store, dirname(database), name, index + 1));
    store.linkSessions(
      {
        sessionId: projects[0]!.session,
        relatedSessionId: projects[1]!.session,
        relation: "related",
        linked: true,
      },
      "agent",
    );
    store.updateProject(projects[3]!.id, { status: "paused" });
    return projects;
  });
});

test.afterAll(async () => {
  await source?.stop();
});

for (const size of [1, 2, 3, 4]) {
  test(`${size} of 4 projects: the preview, the file and an empty computer hold the same`, async ({ page }) => {
    const chosen = made.slice(0, size);
    const ids = chosen.map(({ id }) => id).sort();
    const target = await startOwnServer(`project-export-target-${size}`);
    try {
      await open(page);
      await expect(exportButton(page, 0)).toBeDisabled();
      for (const { name } of chosen) await tick(page, name).check();

      const downloading = page.waitForEvent("download");
      await exportButton(page, size).click();
      const filePath = await (await downloading).path();
      const { scope, tables } = JSON.parse(readFileSync(filePath, "utf8")) as ProjectDataExport;
      expect(scope).toEqual({ projectIds: ids });
      const inFile = contents(tables.sessions.length, tables.knowledge.length, tables.knowledge_pages.length);
      await expect(box(page).getByTestId("project-export-summary")).toContainText(inFile);
      expect(tables.sessions).toHaveLength((size * (size + 1)) / 2);

      await page.goto(`${target.url}/projects/backup`);
      const backups = page.getByRole("region", { name: tt("projects.dataBackup") });
      await backups.getByLabel(tt("projects.importFile")).setInputFiles({
        name: "export.json",
        mimeType: "application/json",
        buffer: readFileSync(filePath),
      });
      await backups.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
      const confirmation = page.getByRole("dialog", { name: tt("projects.confirmProjectDataImport") });
      await confirmation.getByRole("button", { name: tt("projects.import"), exact: true }).click();
      // The list to choose from follows the import without a reload.
      for (const { name } of chosen) await expect(tick(page, name)).toBeVisible();

      const chosenCounts = (await countsOf(source!)).filter(({ projectId }) => ids.includes(projectId));
      expect(await countsOf(target)).toEqual(chosenCounts);
      const back = withStore(target, (store) => store.exportProjectData({ projectIds: ids }).tables);
      const byId = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).sort();
      // A project new to a computer always starts paused there; everything else comes back as it was.
      for (const project of tables.projects) project.status = "paused";
      for (const table of PROJECT_DATA_CARRIED_TABLES) expect(byId(back[table]), table).toEqual(byId(tables[table]));
    } finally {
      await target.stop();
    }
  });
}

test("a link to a project left out is said, and one press takes that project along", async ({ page }) => {
  await open(page);
  await tick(page, "Orchard Web").check();
  const notice = box(page).getByText(tt("projectExport.linksLeftOut", { count: 1, name: "Greenhouse" }));
  await expect(notice).toBeVisible();
  await box(page)
    .getByRole("button", { name: tt("projectExport.addLinked", { name: "Greenhouse" }) })
    .press("Enter");
  await isFocused(tick(page, "Greenhouse"));
  await expect(tick(page, "Greenhouse")).toBeChecked();
  await expect(notice).toBeHidden();
  await expect(exportButton(page, 2)).toBeEnabled();
});

test("the search hides rows and never changes what is chosen", async ({ page }) => {
  await open(page);
  await tick(page, "Trail Map").check();
  const search = box(page).getByRole("searchbox", { name: tt("projectExport.search") });
  await search.fill("green");
  await expect(tick(page, "Trail Map")).toBeHidden();
  await expect(exportButton(page, 1)).toBeEnabled();
  // Every project, not every match: both the bar and the sentence below say so while rows are hidden.
  await all(page).check();
  await expect(box(page).getByTestId("project-export-summary")).toContainText(
    tt("projectExport.summaryAll", { count: 4 }),
  );
  await expect(
    box(page)
      .getByText(tt("projectExport.chosen", { count: 4, total: 4 }))
      .last(),
  ).toBeVisible();
  await search.fill("no such project");
  await expect(box(page).getByText(tt("projectExport.noMatch"))).toBeVisible();
  await expect(exportButton(page, 4)).toBeEnabled();
});

test("works by keyboard, and the focus is never lost when a control goes away", async ({ page }) => {
  await open(page);
  await box(page)
    .getByRole("searchbox", { name: tt("projectExport.search") })
    .focus();
  await page.keyboard.press("Tab");
  await isFocused(all(page));
  await page.keyboard.press("Space");
  await expect(exportButton(page, 4)).toBeEnabled();
  await page.keyboard.press("Tab");
  await isFocused(box(page).getByRole("button", { name: tt("projectExport.clear") }));
  await page.keyboard.press("Enter");
  await expect(exportButton(page, 0)).toBeDisabled();
  await isFocused(tick(page, "Greenhouse"));
  await page.keyboard.press("Space");
  const chip = box(page).getByRole("button", { name: tt("projectExport.removeProject", { name: "Greenhouse" }) });
  await chip.press("Enter");
  await isFocused(tick(page, "Greenhouse"));
  await page.keyboard.press("Space");
  const downloading = page.waitForEvent("download");
  await exportButton(page, 1).press("Enter");
  await downloading;
});

test("the choice comes back, and a project deleted in another tab leaves it with a word", async ({ page, context }) => {
  const doomed = withStore(source!, (store) => addProject(store, dirname(source!.database), "Doomed Project", 1));
  await open(page);
  await tick(page, "Trail Map").check();
  await tick(page, doomed.name).check();
  await expect(exportButton(page, 2)).toBeEnabled();
  await page.reload();
  await expect(exportButton(page, 2)).toBeEnabled();

  const other = await context.newPage();
  await other.goto(`${source!.url}/projects/backup`);
  const status = await other.evaluate(
    async ({ id, confirmationName }) =>
      (
        await fetch(`/api/projects/${id}`, {
          method: "DELETE",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ confirmationName }),
        })
      ).status,
    { id: doomed.id, confirmationName: doomed.name },
  );
  expect(status).toBe(200);
  await expect(box(page).getByText(tt("projectExport.gone", { count: 1 }))).toBeVisible();
  await expect(tick(page, doomed.name)).toHaveCount(0);
  await expect(exportButton(page, 1)).toBeEnabled();
});

test("a choice changed on the way does not change the file, and its button keeps the count it sent", async ({
  page,
}) => {
  await open(page);
  await tick(page, "Trail Map").check();
  let letGo: () => void = () => undefined;
  const held = new Promise<void>((resolve) => (letGo = resolve));
  await page.route("**/api/export", async (route) => {
    await held;
    await route.continue();
  });
  const downloading = page.waitForEvent("download");
  await exportButton(page, 1).click();
  await tick(page, "Greenhouse").check();
  await tick(page, "Orchard Web").check();
  await expect(exportButton(page, 1)).toHaveAttribute("aria-busy", "true");
  letGo();
  const { scope } = JSON.parse(readFileSync(await (await downloading).path(), "utf8")) as ProjectDataExport;
  expect(scope).toEqual({ projectIds: [made[2]!.id] });
  await expect(exportButton(page, 3)).toBeEnabled();
});

test("a refused export names the kind of record and how many, not only that it failed", async ({ page }) => {
  const own = await startOwnServer("project-export-refused");
  try {
    const [broken, other] = withStore(own, (store) => {
      const projects = ["Broken Records", "Other Project"].map((name) =>
        addProject(store, dirname(own.database), name, 1),
      );
      // By hand: no product path writes a decision of another project than its Session's.
      store.databaseHandle
        .prepare("UPDATE session_decisions SET project_id = ? WHERE project_id = ?")
        .run(projects[1]!.id, projects[0]!.id);
      return projects as [Made, Made];
    });
    await open(page, own);
    await tick(page, broken.name).check();
    await tick(page, other.name).check();
    await exportButton(page, 2).click();
    const refusal = box(page).getByRole("alert");
    const kind = tt("projectExport.incompleteKind", { name: tt("labels.dataTable.sessionDecisions"), count: 1 });
    await expect(refusal).toContainText(kind);
    await expect(refusal).not.toContainText("session_decisions");
  } finally {
    await own.stop();
  }
});

test("nothing is lost when the numbers cannot be read: each says so and can be asked again", async ({ page }) => {
  await pretendProjects(page, 9, (index) => `Fictional ${index}`);
  const broken = (url: string) =>
    page.route(url, (route) => route.fulfill({ status: 500, json: { code: "internal_error", error: "x" } }));
  await broken("**/api/export/projects");
  await broken("**/api/export/preview");
  await open(page);
  await expect(box(page).getByText(tt("projectExport.countsFailed"))).toBeVisible();
  await all(page).check();
  await expect(box(page).getByText(tt("projectExport.previewFailed"))).toBeVisible();
  await pretendProjects(page, 9, (index) => `Fictional ${index}`);
  await box(page)
    .getByTestId("project-export-summary")
    .getByRole("button", { name: tt("common.retry") })
    .click();
  await expect(box(page).getByText(contents(108, 27, 1))).toBeVisible();
  await box(page)
    .getByRole("button", { name: tt("common.retry") })
    .click();
  await expect(
    box(page)
      .getByText(tt("projectExport.sessions", { count: 12 }))
      .first(),
  ).toBeVisible();
});

const longName = "a-project-name-that-goes-on-without-one-space-".repeat(6);

for (const width of [1440, 375]) {
  for (const count of [0, 1, 9, 200]) {
    test(`${count} projects at ${width}: every one can be reached and nothing sticks out`, async ({ page }) => {
      await page.setViewportSize({ width, height: 900 });
      await pretendProjects(
        page,
        count,
        (index) => `${String(index).padStart(3, "0")} ${index === 0 ? longName : "Fictional"}`,
      );
      await open(page);
      if (count === 0) {
        await expect(box(page).getByText(tt("projectExport.noProjects"))).toBeVisible();
        await expect(exportButton(page, 0)).toBeDisabled();
        await expectInsidePage(page);
        return;
      }
      const last = tick(page, `${String(count - 1).padStart(3, "0")} ${count === 1 ? longName.trim() : "Fictional"}`);
      if (count > 7)
        await scrollVirtualListToRow(box(page).getByRole("list", { name: tt("projectExport.list") }), last);
      await last.check();
      await expectInsidePage(page);
      await all(page).check();
      await expect(exportButton(page, count)).toBeEnabled();
      if (count > 1) {
        // All but one: the most names the page ever lists.
        await last.uncheck();
        await expect(exportButton(page, count - 1)).toBeEnabled();
        expect((await box(page).boundingBox())!.height).toBeLessThan(1_300);
      }
      await expectInsidePage(page);
      const { violations } = await new AxeBuilder({ page }).include('[data-testid="project-export"]').analyze();
      expect(violations).toEqual([]);
    });
  }
}

test("reads as English when the App does", async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem("work-intelligence:locale", "en-US"));
  await page.goto(`${source!.url}/projects/backup`);
  await tick(page, "Orchard Web").check();
  const english = (key: Parameters<typeof textIn>[1], params?: Parameters<typeof textIn>[2]) =>
    box(page).getByText(textIn("en-US", key, params));
  await expect(english("projectExport.linksLeftOut", { count: 1, name: "Greenhouse" })).toBeVisible();
  await expect(english("projectExport.export", { count: 1 })).toBeVisible();
  await expect(english("projectExport.sessions", { count: 1 }).first()).toBeVisible();
});
