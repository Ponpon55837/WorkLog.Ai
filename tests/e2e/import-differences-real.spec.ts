import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test, type Page } from "@playwright/test";
import type { ProjectDataExport } from "../../packages/core/dist/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { textIn, tt, type Locale } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

/** Two computers with the API of the first: what the page shows and imports is what the core planned and wrote. */

const TITLES = ["Round the yield report", "Name the hives", "Sort the orchard list"] as const;

let server: OwnServer;
let here: WorkIntelligenceStore;
let there: WorkIntelligenceStore;
let projectId: string;
let sessionIds: string[];

const open = (path: string) => new WorkIntelligenceStore(path, { backup: { directory: `${path}-backups` } });
const everything = (store: WorkIntelligenceStore): ProjectDataExport =>
  store.exportProjectData({ projectIds: [projectId] });

function summaries(store: WorkIntelligenceStore): string[] {
  const byId = new Map(everything(store).tables.sessions.map(({ id, summary }) => [id, String(summary)]));
  return sessionIds.map((id) => byId.get(id)!);
}

function change(store: WorkIntelligenceStore, sessionId: string, summary: string): void {
  // An import adds a project paused.
  store.updateProject(projectId, { status: "tracked" });
  const saved = store.updateSessionSummary({
    sessionId,
    idempotencyKey: `${sessionId}-${summary}`,
    mode: "replace",
    summary,
  });
  if (saved.outcome !== "summary_updated") throw new Error(`Expected a new summary, got ${saved.outcome}`);
}

test.beforeEach(async () => {
  server = await startOwnServer("import-differences");
  here = open(server.database);
  const root = join(dirname(server.database), "hive");
  mkdirSync(root);
  projectId = here.addProject("Hive", root).id;
  here.updateProject(projectId, { status: "tracked" });
  sessionIds = TITLES.map((title, index) => {
    const saved = here.finalizeSession({
      projectRoot: root,
      idempotencyKey: `real-${index}`,
      title,
      summary: `Synthetic ${index}.`,
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session");
    return saved.session.id;
  });
  decide(here, "agent_autonomous");
  there = open(join(dirname(server.database), "there.sqlite"));
  there.importProjectData({ bundle: everything(here), strategy: "newer-wins" });
  for (const id of sessionIds) change(here, id, "Local");
  for (const id of sessionIds) change(there, id, "Theirs");
});

test.afterEach(async () => {
  here.close();
  there.close();
  await server.stop();
});

async function chooseTheirFile(page: Page) {
  const path = join(dirname(server.database), "theirs.json");
  writeFileSync(path, JSON.stringify(everything(there)));
  await page.getByTestId("project-import-dropzone").locator("input[type=file]").setInputFiles(path);
  await expect(page.getByTestId("project-import-preview")).toBeVisible();
  return page.getByTestId("import-differences");
}

/** Says who made the one decision of the first record. */
function decide(store: WorkIntelligenceStore, origin: "agent_autonomous" | "user_requested"): void {
  store.updateProject(projectId, { status: "tracked" });
  const decisions = [{ text: "Round each yield to whole crates.", origin }];
  const input = { sessionId: sessionIds[0]!, idempotencyKey: `decide-${origin}`, mode: "patch" as const };
  const saved = store.updateSessionWorkSummary({ ...input, workSummary: { decisions } }, "web");
  if (saved.outcome !== "work_summary_updated") throw new Error(`Expected a decision, got ${saved.outcome}`);
}

const decision = (store: WorkIntelligenceStore) => everything(store).tables.session_decisions[0]!;

function review(store: WorkIntelligenceStore, reviewStatus: "confirmed" | "rejected"): void {
  const project = store.listProjects().find(({ id }) => id === projectId)!;
  const reviewed = store.reviewSessionDecision({
    decisionId: String(decision(store).id),
    projectRoot: project.rootPath,
    reviewStatus,
  });
  if (reviewed.outcome !== "session_decision_reviewed") throw new Error(`Expected a review, got ${reviewed.outcome}`);
}

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** `message` with `{name}` read as the record's name and the time the page puts behind every name. */
function naming(message: string, title: string): RegExp {
  const [before, after] = message.split("|").map(literal);
  return new RegExp(`${before}${literal(title)} ?[（(][^（()）]+[）)]${after}`);
}

const chooseFor = (page: Page, locale: Locale, title: string) =>
  page.getByRole("radiogroup", {
    name: naming(textIn(locale, "importDifferences.chooseFor", { name: "|" }), title),
  });

const side = (page: Page, name: string, value: "local" | "file") =>
  chooseFor(page, "zh-TW", name).getByRole("radio", { name: tt(`importDifferences.${value}`), exact: true });

async function importNow(page: Page): Promise<void> {
  await page.getByRole("button", { name: tt("projects.confirmAndImport") }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: tt("projects.import"), exact: true })
    .click();
}

test("writes the sides chosen on the page, and the other computer is not asked again", async ({ page }) => {
  await page.goto(`${server.url}/projects/backup`);
  const box = await chooseTheirFile(page);
  for (const title of TITLES) await expect(side(page, title, "file")).toBeChecked();
  await side(page, TITLES[1], "local").click();
  await box
    .getByRole("button", {
      name: naming(
        tt("importDifferences.differenceActionOf", { action: tt("importDifferences.showDifference"), name: "|" }),
        TITLES[0],
      ),
    })
    .click();
  await expect(box.getByTestId("import-difference-field").first()).toContainText("Theirs");
  const { violations } = await new AxeBuilder({ page }).analyze();
  expect(violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`))).toEqual([]);

  await importNow(page);
  await expect(page.getByTestId("import-differences-result")).toHaveText(
    tt("importDifferences.took", { file: 2, local: 1 }),
  );
  expect(summaries(here)).toEqual(["Theirs", "Local", "Theirs"]);

  const back = there.importProjectData({ bundle: everything(here), strategy: "newer-wins" });
  expect(back.taken).toBeUndefined();
  expect(summaries(there)).toEqual(["Theirs", "Local", "Theirs"]);
  await expect(await chooseTheirFile(page)).toHaveCount(0);
});

test("reads the differences again when the data here changed after the preview, and writes nothing before", async ({
  page,
}) => {
  await page.goto(`${server.url}/projects/backup`);
  await chooseTheirFile(page);
  await expect(side(page, TITLES[0], "file")).toBeChecked();
  change(here, sessionIds[0]!, "Local again");
  const refused = page.waitForResponse((response) => response.status() === 409);
  await importNow(page);
  await refused;
  await expect(page.getByText(tt("projects.importPlanChanged"))).toBeVisible();
  expect(summaries(here)).toEqual(["Local again", "Local", "Local"]);
  await expect(side(page, TITLES[0], "local")).toBeChecked();
});

for (const [width, locale] of [
  [1440, "zh-TW"],
  [390, "zh-TW"],
  [390, "en-US"],
] as const) {
  test.describe(`a decision that waits for its record, at ${width} in ${locale}`, () => {
    test.use({ viewport: { width, height: 900 }, locale, deviceScaleFactor: 2 });

    test("is counted as not chosen, and says so, until the record has a side", async ({ page }) => {
      review(here, "confirmed");
      review(there, "rejected");
      decide(there, "user_requested");
      await page.goto(`${server.url}/projects/backup`);
      await chooseTheirFile(page);
      await page
        .getByLabel(textIn(locale, "projects.importStrategy"))
        .selectOption({ label: textIn(locale, "projects.importStrategyMerge") });
      const row = page.getByTestId("import-difference").filter({ hasText: "Round each yield" });
      await expect(row).toContainText(
        naming(textIn(locale, "importDifferences.why.session", { name: "|" }), TITLES[0]),
      );
      const choose = (name: string) =>
        chooseFor(page, locale, name)
          .getByRole("radio", { name: textIn(locale, "importDifferences.file"), exact: true })
          .click();
      await choose("Round each yield to whole crates.");
      const summary = page.getByTestId("import-differences-summary");
      const some = (counts: Record<string, number>) => textIn(locale, "importDifferences.willTakeSome", counts);
      await expect(summary).toHaveText(
        textIn(locale, "importDifferences.willTakeSomeWaiting", { file: 0, local: 0, undecided: 3, waiting: 1 }),
      );
      await expect(row).toContainText(
        naming(textIn(locale, "importDifferences.why.session", { name: "|" }), TITLES[0]),
      );
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        0,
      );
      if (process.env.WI_SHOTS) {
        // As tall as the list, which a screenshot would else scroll and cut.
        await page.setViewportSize({ width, height: 2400 });
        const path = `${process.env.WI_SHOTS}/waits-${width}-${locale}.png`;
        await page.getByTestId("import-differences").screenshot({ path });
      }
      await choose(TITLES[0]);
      await expect(summary).toHaveText(some({ file: 2, local: 0, undecided: 2 }));
      await expect(row).toContainText(textIn(locale, "importDifferences.why.picked"));
      await page.getByRole("button", { name: textIn(locale, "projects.confirmAndImport") }).click();
      await page
        .getByRole("dialog")
        .getByRole("button", { name: textIn(locale, "projects.import"), exact: true })
        .click();
      await expect(page.getByTestId("import-differences-result")).toHaveText(
        textIn(locale, "importDifferences.tookSome", { file: 2, local: 0, undecided: 2 }),
      );
      expect(decision(here)).toMatchObject({ origin: "user_requested", review_status: "rejected" });
    });
  });
}

for (const [width, locale] of [
  [1440, "zh-TW"],
  [1440, "en-US"],
  [390, "zh-TW"],
  [390, "en-US"],
] as const) {
  test.describe(`at ${width} in ${locale}`, () => {
    test.use({ viewport: { width, height: 900 }, locale });

    test("has no accessibility violation and no sideways scroll", async ({ page }) => {
      await page.goto(`${server.url}/projects/backup`);
      const box = await chooseTheirFile(page);
      await box.locator("button[aria-expanded]").first().click();
      await expect(box.getByTestId("import-difference-field").first()).toBeVisible();
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`))).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        0,
      );
      if (process.env.WI_SHOTS) await box.screenshot({ path: `${process.env.WI_SHOTS}/${width}-${locale}.png` });
    });
  });
}
