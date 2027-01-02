// Findings B3, B6, B8, B9, B13 and B14: what the screen says does not fit what was asked or what is stored.
// `test.fail` stands right before the assertion the finding is about, so that a broken fixture still fails the test.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Route } from "@playwright/test";
import { LANGUAGE_NAMES, textIn, tt } from "../helpers/i18n.js";
import { addRule, addSession, closeSite, openSite, openStore, type Site } from "./site.js";

const fails = (route: Route): Promise<void> => route.fulfill({ status: 500, json: { error: "down" } });

let site: Site;
test.beforeEach(async () => {
  site = await openSite("said-and-stored");
});
test.afterEach(() => closeSite(site));

test("B3: the question before a restore follows the language chosen on the page", async ({ page }) => {
  const sessionId = addSession(site, "Oil the gate");
  site.store.setSessionVoid({ sessionId, voided: true, reason: "Made by mistake." });
  await page.goto(`${site.server.url}/sessions?session=${sessionId}`);
  await page.keyboard.press("ControlOrMeta+k");
  const palette = page.getByRole("dialog", { name: tt("common.searchOrJumpToA") });
  await palette.getByRole("combobox").fill("language");
  await palette.getByRole("option", { name: tt("palette.language", { language: LANGUAGE_NAMES["en-US"] }) }).click();
  await page.getByRole("button", { name: textIn("en-US", "session.restore"), exact: true }).click();
  const question = page.getByRole("dialog");
  await expect(question.getByRole("button", { name: textIn("en-US", "session.restore") })).toBeVisible();
  const title = (await question.getByRole("heading").first().textContent())?.trim();
  expect(title).toBe(textIn("en-US", "session.restoreThisSession"));
});

test("B6: a file name narrows the list of often changed files", async ({ page }) => {
  addSession(site, "Move the hives", { changedFiles: ["src/hive.ts", "src/gate.ts"] });
  await page.goto(`${site.server.url}/graph/hotspots`);
  const board = page.getByTestId("graph-hotspots");
  await expect(board.getByTestId("hotspot")).toHaveCount(2);
  const answered = page.waitForResponse((response) => response.url().includes("hotspots"));
  await board.getByPlaceholder(tt("graph.findFileName")).fill("hive");
  await page.keyboard.press("Enter");
  await answered;
  test.fail(true, "B6: the request leaves the typed name out");
  await expect(board.getByTestId("hotspot")).toHaveCount(1, { timeout: 3000 });
});

test("B8: an import says it updated as many records as it asked about", async ({ page }) => {
  const ids = ["Both sides", "One side"].map((title) => addSession(site, title));
  const there = openStore(join(dirname(site.server.database), "there.sqlite"));
  try {
    const all = (store: typeof there) => store.exportProjectData({ projectIds: [site.projectId] });
    there.importProjectData({ bundle: all(site.store), strategy: "newer-wins" });
    there.updateProject(site.projectId, { status: "tracked" });
    const change = (store: typeof there, sessionId: string, summary: string) =>
      store.updateSessionSummary({ sessionId, idempotencyKey: `${sessionId}-${summary}`, mode: "replace", summary });
    change(site.store, ids[0]!, "Local.");
    for (const id of ids) change(there, id, "Theirs.");
    const path = join(dirname(site.server.database), "theirs.json");
    writeFileSync(path, JSON.stringify(all(there)));
    await page.goto(`${site.server.url}/projects/backup`);
    await page.getByTestId("project-import-dropzone").locator("input[type=file]").setInputFiles(path);
    await expect(page.getByTestId("import-differences-summary")).toContainText(
      tt("importDifferences.willTake", { file: 1, local: 0 }),
    );
  } finally {
    there.close();
  }
  await page.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
  const question = page.getByRole("dialog");
  const updated = (text: string | null) => /更新 (\d+) 筆/.exec(text ?? "")?.[1];
  const asked = updated(await question.textContent());
  expect(asked).toBeDefined();
  await question.getByRole("button", { name: tt("projects.import"), exact: true }).click();
  const result = page.getByTestId("project-import-result");
  await expect(result).toBeVisible();
  const said = updated(await result.textContent());
  expect(said).toBeDefined();
  expect(said).toBe(asked);
});

test("B9: choosing Archived does not leave a rule in effect beside the list", async ({ page }) => {
  addRule(site, "Gate rule");
  const archived = addRule(site, "Old rule");
  site.store.updateKnowledge({ projectRoot: site.root, knowledgeId: archived, status: "archived" }, "user");
  await page.goto(`${site.server.url}/knowledge/list`);
  const row = page.getByTestId("knowledge-row");
  await row.filter({ hasText: "Gate rule" }).getByRole("button").click();
  const reader = page.getByTestId("knowledge-reader");
  await expect(reader).toContainText("Gate rule");
  await page.getByRole("combobox", { name: tt("common.status"), exact: true }).selectOption("archived");
  await expect(row).toHaveCount(1);
  await expect(row).toContainText("Old rule");
  await expect(reader).not.toContainText("Gate rule", { timeout: 3000 });
});

test("B9: a record opened by its address stays until a filter is changed, and a listed one stays after it", async ({
  page,
}) => {
  addRule(site, "Gate rule");
  addRule(site, "Hive rule");
  const archived = addRule(site, "Old rule");
  site.store.updateKnowledge({ projectRoot: site.root, knowledgeId: archived, status: "archived" }, "user");
  await page.goto(`${site.server.url}/knowledge/list?project=${site.projectId}&knowledge=${archived}`);
  const reader = page.getByTestId("knowledge-reader");
  await expect(page.getByTestId("knowledge-row")).toHaveCount(2);
  await expect(reader).toContainText("Old rule");

  const status = page.getByRole("combobox", { name: tt("common.status"), exact: true });
  await status.selectOption("archived");
  await expect(page.getByTestId("knowledge-row")).toHaveCount(1);
  await expect(reader).toContainText("Old rule");
  await expect(page).toHaveURL(new RegExp(archived));

  await status.selectOption("active");
  await expect(page.getByTestId("knowledge-row")).toHaveCount(2);
  await expect(reader).not.toContainText("Old rule");
  await expect(reader).toContainText(/Gate rule|Hive rule/);
  await expect(page).not.toHaveURL(new RegExp(archived));
});

test("B9: a Knowledge page that leaves the list with a filter leaves the reader too", async ({ page }) => {
  const sourceSessionIds = [addSession(site, "Hives")];
  const named = { projectRoot: site.root, slug: "architecture" };
  site.store.requestKnowledgePageUpdate(named);
  const read = site.store.getKnowledgePageContext(named);
  if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
  const sections = [{ heading: "Where the hives stand", content: "Made up.", sourceSessionIds }];
  const input = { ...named, idempotencyKey: "first", reviewToken: read.reviewToken, sections };
  expect(site.store.saveKnowledgePage(input).outcome).toBe("knowledge_page_saved");
  await page.goto(`${site.server.url}/knowledge/pages`);
  const row = page.getByTestId("knowledge-page-row");
  await row.first().getByRole("button").click();
  const reader = page.getByTestId("knowledge-page-reader");
  await expect(reader).toContainText("Where the hives stand");
  await page.getByRole("combobox", { name: tt("common.status"), exact: true }).selectOption("missing");
  await expect(row).toHaveCount(0);
  await expect(reader).toHaveCount(0);
});

test("B13: choosing another end takes away the connection found for the last pair", async ({ page }) => {
  for (const title of ["Work one", "Work two", "Work three"])
    addSession(site, title, { changedFiles: ["src/hive.ts"] });
  await page.goto(`${site.server.url}/graph`);
  await page.getByRole("button", { name: tt("threads.findConnection") }).click();
  const dialog = page.getByRole("dialog", { name: tt("threads.findConnection") });
  const choose = async (key: "threads.pathFrom" | "threads.pathTo", title: string) => {
    const select = dialog.getByRole("combobox", { name: tt(key) });
    const option = await select.locator("option").filter({ hasText: title }).getAttribute("value");
    await select.selectOption(option);
  };
  await choose("threads.pathFrom", "Work one");
  await choose("threads.pathTo", "Work two");
  await dialog.getByRole("button", { name: tt("graph.findPath") }).click();
  const steps = dialog.getByTestId("graph-path").getByRole("listitem");
  await expect(steps.filter({ hasText: "Work two" })).toHaveCount(1);
  await choose("threads.pathTo", "Work three");
  await expect(steps.filter({ hasText: "Work two" })).toHaveCount(0, { timeout: 3000 });
  await dialog.getByRole("button", { name: tt("graph.findPath") }).click();
  await expect(steps.filter({ hasText: "Work three" })).toHaveCount(1);
});

test("B14: pages that could not be read are not called absent", async ({ page }) => {
  await page.route(/\/api\/knowledge-pages/, (route) => route.fulfill({ status: 500, json: { error: "down" } }));
  await page.goto(`${site.server.url}/knowledge/pages`);
  const list = page.getByTestId("knowledge-pages");
  await expect(list).toContainText(tt("knowledge.couldNotLoadKnowledgePages"));
  await expect(list).not.toContainText(tt("knowledge.noKnowledgePagesYet"), { timeout: 3000 });
});

test("B14: the pages of one project that could not be read are not called missing", async ({ page }) => {
  await page.route(/\/api\/knowledge-pages/, fails);
  await page.goto(`${site.server.url}/knowledge/pages?project=${site.projectId}`);
  const list = page.getByTestId("knowledge-pages");
  await expect(list).toContainText(tt("knowledge.couldNotLoadKnowledgePages"));
  await expect(list).not.toContainText(tt("common.notCreatedYet"));
});

for (const { name, path, api, failure, none } of [
  {
    name: "often changed files",
    path: "/graph/hotspots",
    api: /\/api\/insights\/hotspots/,
    failure: "graph.couldNotLoadHotspotFiles",
    none: "graph.noHotspotsInThisPeriod",
  },
  {
    name: "backups",
    path: "/projects/backup",
    api: /\/api\/backups/,
    failure: "projects.couldNotLoadTheBackup",
    none: "projects.noBackupsYet",
  },
  {
    name: "raw records of a report",
    path: "/reports/raw",
    api: /\/api\/sessions\?/,
    failure: "reports.couldNotLoadTheReport",
    none: "reports.noRawSessionsInThis",
  },
] as const) {
  test(`B14: ${name} that could not be read are not called absent`, async ({ page }) => {
    addSession(site, "Move the hives", { changedFiles: ["src/hive.ts"] });
    await page.route(api, fails);
    await page.goto(`${site.server.url}${path}`);
    await expect(page.getByText(tt(failure)).first()).toBeVisible();
    await expect(page.getByText(tt(none))).toHaveCount(0);
  });
}

test("B14: work that could not be read again without the search is not called absent", async ({ page }) => {
  addSession(site, "Move the hives");
  await page.goto(`${site.server.url}/sessions?q=lighthouse`);
  const list = page.locator("#sessions-panel-sessions");
  await expect(list).toContainText(tt("sessions.noSessionsMatchTheFilters"));
  await page.route(/\/api\/sessions\?/, fails);
  await list.getByRole("button", { name: tt("common.clearFilters") }).click();
  await expect(page.getByTestId("sessions-error")).toContainText(tt("sessions.couldNotLoadWorkHistory"));
  await expect(list).not.toContainText(tt("common.noWorkRecordsYet"));
  await expect(list).not.toContainText(tt("sessions.noSessionsMatchTheFilters"));
});

test("B14: open items of another status are not called absent while they are read", async ({ page }) => {
  addSession(site, "Move the hives");
  let answer = (): void => undefined;
  const held = new Promise<void>((resolve) => (answer = resolve));
  await page.route(/\/api\/outstanding-items\?.*status=completed/, async (route) => {
    await held;
    await route.continue();
  });
  await page.goto(`${site.server.url}/sessions/outstanding`);
  await expect(page.getByTestId("outstanding-items-empty")).toBeVisible();
  const asked = page.waitForRequest(/\/api\/outstanding-items\?.*status=completed/);
  await page.getByRole("combobox", { name: tt("common.status"), exact: true }).selectOption("completed");
  await asked;
  await expect(page.getByTestId("outstanding-items-empty")).toHaveCount(0);
  answer();
  await expect(page.getByTestId("outstanding-items-empty")).toBeVisible();
});

test("B14: Sessions to link that could not be searched are not called absent", async ({ page }) => {
  const sessionId = addSession(site, "Move the hives");
  await page.goto(`${site.server.url}/sessions?session=${sessionId}`);
  await page.route(/\/api\/sessions\?/, fails);
  const links = page.getByTestId("session-links");
  await links.getByText(tt("session.linkedSessions")).click();
  await links.getByRole("button", { name: tt("session.addLink") }).click();
  const dialog = page.getByRole("dialog", { name: tt("session.addSessionLink") });
  await expect(dialog).toContainText(tt("session.couldNotSearchSessions"));
  await expect(dialog).not.toContainText(tt("session.noMatchingSessions"));
});
