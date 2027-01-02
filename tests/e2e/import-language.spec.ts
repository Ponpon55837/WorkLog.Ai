// The import and the export in an English browser with the real API: no sentence the server writes is left in Chinese.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import {
  DISPLAY_LANGUAGE_HEADER,
  type ProjectDataExport,
  type ProjectDataImportStaged,
} from "../../packages/core/dist/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { countedUp } from "../helpers/row-versions.js";
import { textIn, type MessageKey } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

const CHINESE = /[\p{Script=Han}，。：；（）「」、]/u;
const NEWER = 'The imported data is newer; choose "Newer wins" to update the local data.';
const NEWER_ZH = "匯入資料較新；選擇「較新者優先」即可更新本機資料。";
const TITLES = ["Prune the hedge", "Count the apples"] as const;
const en = (key: MessageKey, params?: Record<string, string | number>) => textIn("en-US", key, params);

let server: OwnServer;
let here: WorkIntelligenceStore;
let there: WorkIntelligenceStore;
let projectId: string;
let sessionIds: string[];

const open = (path: string) => new WorkIntelligenceStore(path, { backup: { directory: `${path}-backups` } });
const everything = (store: WorkIntelligenceStore): ProjectDataExport =>
  store.exportProjectData({ projectIds: [projectId] });

function change(store: WorkIntelligenceStore, sessionId: string, summary: string): void {
  // An import adds a project paused.
  store.updateProject(projectId, { status: "tracked" });
  const saved = store.updateSessionSummary({ sessionId, idempotencyKey: summary, mode: "replace", summary });
  if (saved.outcome !== "summary_updated") throw new Error(`Expected a new summary, got ${saved.outcome}`);
}

test.use({ locale: "en-US" });

test.beforeEach(async () => {
  server = await startOwnServer("import-language");
  here = open(server.database);
  const root = join(dirname(server.database), "orchard");
  mkdirSync(root);
  projectId = here.addProject("Fictional orchard", root).id;
  here.updateProject(projectId, { status: "tracked" });
  sessionIds = TITLES.map((title) => {
    const saved = here.finalizeSession({ projectRoot: root, idempotencyKey: title, title, summary: "Synthetic." });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session");
    return saved.session.id;
  });
  there = open(join(dirname(server.database), "there.sqlite"));
});

test.afterEach(async () => {
  here.close();
  there.close();
  await server.stop();
});

type Answer = { url: string; ok: boolean; text: string };

/** Keeps each answer of the import and the export. Read in the page: the browser drops the body of a file upload. */
async function listen(page: Page): Promise<Answer[]> {
  const answers: Answer[] = [];
  await page.exposeFunction("keepAnswer", (answer: Answer) => void answers.push(answer));
  await page.addInitScript(() => {
    const { fetch, keepAnswer } = window as typeof window & { keepAnswer: (answer: Answer) => Promise<void> };
    window.fetch = async (...request) => {
      const response = await fetch(...request);
      if (/\/api\/(import|export)/.test(response.url))
        await keepAnswer({ url: response.url, ok: response.ok, text: await response.clone().text() });
      return response;
    };
  });
  return answers;
}

async function expectEnglish(page: Page): Promise<void> {
  const shown = await page.evaluate(() => [
    document.body.innerText,
    ...[...document.querySelectorAll("[title], [aria-label]")].flatMap((element) => [
      element.getAttribute("title") ?? "",
      element.getAttribute("aria-label") ?? "",
    ]),
  ]);
  expect(shown.filter((text) => CHINESE.test(text))).toEqual([]);
}

async function chooseFile(page: Page, content: unknown): Promise<void> {
  const path = join(dirname(server.database), "chosen.json");
  writeFileSync(path, typeof content === "string" ? content : JSON.stringify(content));
  const answered = page.waitForResponse(
    (response) => response.url().includes("/api/import/staged") && response.request().method() === "POST",
  );
  await page.getByTestId("project-import-dropzone").locator("input[type=file]").setInputFiles(path);
  await answered;
}

async function importNow(page: Page): Promise<void> {
  await page.getByRole("button", { name: en("projects.confirmAndImport") }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toBeVisible();
  await expectEnglish(page);
  await dialog.getByRole("button", { name: en("projects.import"), exact: true }).click();
}

async function shot(page: Page, name: string): Promise<void> {
  if (process.env.WI_SHOTS) await page.screenshot({ path: `${process.env.WI_SHOTS}/${name}.png`, fullPage: true });
}

test("says in English why a record stays out, and imports and exports", async ({ page }) => {
  const newer = everything(here);
  const session = newer.tables.sessions[0]!;
  session.summary = "Later.";
  session.vv = countedUp(session);
  session.updated_at = new Date(Date.parse(String(session.updated_at)) + 3_600_000).toISOString();
  session.content_updated_at = session.updated_at;
  const answers = await listen(page);
  await page.goto(`${server.url}/projects/backup`);
  await chooseFile(page, newer);
  await page.getByLabel(en("projects.importStrategy")).selectOption({ label: en("projects.importStrategyMerge") });
  const reasons = page.getByTestId("project-import-conflict-groups");
  await expect(reasons).toContainText(NEWER);
  await expectEnglish(page);
  await shot(page, "reasons");

  // The same staged file, asked for in Chinese in between.
  const staged = answers.map((answer) => /staged\/([^/]+)\/preview/.exec(answer.url)?.[1]).find(Boolean);
  const chinese = await page.request.post(`${server.url}/api/import/staged/${staged}/preview`, {
    data: { strategy: "merge" },
    headers: { [DISPLAY_LANGUAGE_HEADER]: "zh-TW" },
  });
  expect(await chinese.text()).toContain(NEWER_ZH);
  await page.getByRole("button", { name: en("projects.previewAgain") }).click();
  await expect(reasons).toContainText(NEWER);

  await page.getByLabel(en("projects.importStrategy")).selectOption({ label: en("projects.importStrategyNewerWins") });
  await expect(reasons).toHaveCount(0);
  await importNow(page);
  await expect(page.getByTestId("project-import-result")).toBeVisible();
  await expectEnglish(page);

  const box = page.getByTestId("project-export");
  await box.getByRole("checkbox", { name: "Fictional orchard" }).check();
  await expectEnglish(page);
  const download = page.waitForEvent("download");
  await box.getByRole("button", { name: en("projectExport.export", { count: 1 }) }).click();
  const saved = JSON.parse(readFileSync(await (await download).path(), "utf8")) as ProjectDataExport;
  expect(saved.tables.sessions.map(({ summary }) => summary).sort()).toEqual(["Later.", "Synthetic."]);
  expect(answers.some(({ url, text }) => url.includes("/preview") && text.includes("The imported data is newer"))).toBe(
    true,
  );
  // The exported file holds the note of the replaced summary as it is stored: in both languages, for whoever reads it.
  const notes = /"summary":"匯入時[^"]+。 The import replaced the summary [^"]+"/g;
  for (const { url, text } of answers) expect(text.replace(notes, ""), url).not.toMatch(CHINESE);
});

test("chooses a side for each record, and reads the list again after a change here, in English", async ({ page }) => {
  there.importProjectData({ bundle: everything(here), strategy: "newer-wins" });
  for (const id of sessionIds) change(here, id, `Here ${id}`);
  for (const id of sessionIds) change(there, id, `There ${id}`);
  await page.goto(`${server.url}/projects/backup`);
  await chooseFile(page, everything(there));
  const box = page.getByTestId("import-differences");
  await box.locator("button[aria-expanded]").first().click();
  await expect(box.getByTestId("import-difference-field").first()).toBeVisible();
  await expectEnglish(page);
  await shot(page, "choices");

  const refused = page.waitForResponse((response) => response.status() === 409);
  change(here, sessionIds[0]!, "Changed after the preview");
  await importNow(page);
  expect(await (await refused).text()).not.toMatch(CHINESE);
  await expect(page.getByText(en("projects.importPlanChanged"))).toBeVisible();
  await expectEnglish(page);

  await page
    // The page puts each record's time behind its name.
    .getByRole("radiogroup", {
      name: new RegExp(`${en("importDifferences.chooseFor", { name: `${TITLES[1]} \\([^()]+\\)` })}`),
    })
    .getByRole("radio", { name: en("importDifferences.local"), exact: true })
    .click();
  await importNow(page);
  await expect(page.getByTestId("import-differences-result")).toBeVisible();
  await expectEnglish(page);
});

test("says in English why a file or an export is refused", async ({ page }) => {
  const good = everything(here);
  there.importProjectData({ bundle: good, strategy: "newer-wins" });
  there.updateProject(projectId, { status: "tracked" });
  // A value is written from the file only where this computer has none to keep: in a record it does not have.
  const title = "Mend the gate";
  const projectRoot = there.listProjects()[0]!.rootPath;
  const added = there.finalizeSession({ projectRoot, idempotencyKey: title, title, summary: "Synthetic." });
  if (added.outcome !== "finalized") throw new Error("Expected a Session");
  const altered = (alter: (bundle: ProjectDataExport) => void, from = good) => {
    const bundle = structuredClone(from);
    alter(bundle);
    return bundle;
  };
  // Read, and previewed: with the reason its record stays out, or with the value of it that nobody can read.
  const previewed = ["missing project", "damaged value"];
  const files: [string, unknown][] = [
    ["not JSON", "{ not json"],
    ["not an export", { hello: "world" }],
    ["newer schema", altered((bundle) => (bundle.schemaVersion += 1))],
    ["old schema", altered((bundle) => (bundle.schemaVersion = 1))],
    ["wrong value", altered((bundle) => (bundle.tables.sessions[0]!.title = 7))],
    ["wrong shape", altered((bundle) => Object.assign(bundle.tables.sessions, { 0: "a text" }))],
    [
      "damaged value",
      altered(({ tables }) => {
        tables.sessions.find(({ id }) => id === added.session.id)!.work_summary_json = "7";
      }, everything(there)),
    ],
    ["missing project", altered((bundle) => (bundle.tables.sessions[0]!.project_id = "absent"))],
  ];
  const answers = await listen(page);
  await page.goto(`${server.url}/projects/backup`);
  const said: Record<string, string> = {};
  for (const [name, content] of files) {
    answers.length = 0;
    await chooseFile(page, content);
    // A new file first drops the one before, which answers without a text.
    const staged = () => answers.filter(({ url, text }) => url.includes("/api/import/staged") && text !== "");
    await expect.poll(() => staged().length, name).toBe(1);
    const [{ ok, text }] = staged() as [Answer];
    expect(ok, name).toBe(previewed.includes(name));
    expect(text, name).not.toMatch(CHINESE);
    const damaged = en("projects.unreadableCellsOnImport", { count: 1 });
    if (name === "missing project") await expect(page.getByTestId("project-import-conflict-groups")).toBeVisible();
    if (name === "damaged value") await expect(page.getByText(damaged)).toBeVisible();
    await expectEnglish(page);
    if (!ok) said[name] = (JSON.parse(text) as { error: string }).error;
    else {
      const { conflictGroups, unreadableCells } = (JSON.parse(text) as ProjectDataImportStaged).preview;
      said[name] = unreadableCells === 1 ? damaged : conflictGroups.map(({ reason }) => reason).join(" ");
    }
  }
  expect(new Set(Object.values(said)).size).toBe(files.length);
  if (process.env.WI_SHOTS) writeFileSync(`${process.env.WI_SHOTS}/refusals.json`, JSON.stringify(said, null, 1));
  await shot(page, "refused");

  // The project is deleted in another window after this page listed it.
  const box = page.getByTestId("project-export");
  await box.getByRole("checkbox", { name: "Fictional orchard" }).check();
  await page.route("**/api/export", (route) =>
    route.continue({ postData: JSON.stringify({ projectIds: ["synthetic-absent-project"] }) }),
  );
  await box.getByRole("button", { name: en("projectExport.export", { count: 1 }) }).click();
  // The page has words of its own for this one; the sentence of the server is asked for in import-language.test.ts.
  await expect(box).toContainText(en("format.projectNotFoundRefreshThe"));
  await expectEnglish(page);
});
