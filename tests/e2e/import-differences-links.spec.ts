import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { textIn } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

/** Links of two works of one title: each row says who continues whom, and no mark of an end is cut away. */

const LONG = "Recalibrate the honey extractor drum and its overflow sensor before the late summer harvest ".repeat(3);
// Title of both ends, and the two times their work was completed.
const PAIRS = [
  ["Fix the login", "2026-03-02T09:00:00.000Z", "2026-03-04T15:30:00.000Z"],
  ["Sort the orchard list", "2026-03-05T10:00:00.000Z", "2026-03-05T10:00:00.000Z"],
  [LONG.trim(), "2026-03-06T08:00:00.000Z", "2026-03-07T11:00:00.000Z"],
] as const;

let server: OwnServer;
let here: WorkIntelligenceStore;
let file: string;

const open = (path: string) => new WorkIntelligenceStore(path, { backup: { directory: `${path}-backups` } });

test.beforeEach(async () => {
  server = await startOwnServer("import-differences-links");
  here = open(server.database);
  const root = join(dirname(server.database), "hive");
  mkdirSync(root);
  const projectId = here.addProject("Hive", root).id;
  here.updateProject(projectId, { status: "tracked" });
  const pairs = PAIRS.map(([title, ...times], pair) => {
    const ids = times.map((completedAt, index) => {
      const saved = here.finalizeSession({
        projectRoot: root,
        idempotencyKey: `link-${pair}-${index}`,
        title,
        summary: "Synthetic.",
        completedAt,
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (saved.outcome !== "finalized") throw new Error("Expected a Session");
      return saved.session.id;
    });
    return { sessionId: ids[0]!, relatedSessionId: ids[1]!, linked: true };
  });
  const everything = (store: WorkIntelligenceStore) => store.exportProjectData({ projectIds: [projectId] });
  for (const ends of pairs) here.linkSessions({ ...ends, relation: "related" }, "web");
  const there = open(join(dirname(server.database), "there.sqlite"));
  there.importProjectData({ bundle: everything(here), strategy: "newer-wins" });
  there.updateProject(projectId, { status: "tracked" });
  for (const ends of pairs) {
    here.linkSessions({ ...ends, relation: "continues" }, "web");
    here.linkSessions({ ...ends, relation: "related" }, "web");
    there.linkSessions({ ...ends, relation: "continues" }, "web");
  }
  file = join(dirname(server.database), "theirs.json");
  writeFileSync(file, JSON.stringify(everything(there)));
  there.close();
});

test.afterEach(async () => {
  here.close();
  await server.stop();
});

for (const [width, locale] of [
  [1440, "zh-TW"],
  [1440, "en-US"],
  [390, "zh-TW"],
  [390, "en-US"],
] as const) {
  test.describe(`link differences at ${width} in ${locale}`, () => {
    test.use({ viewport: { width, height: 900 }, locale, deviceScaleFactor: 2 });

    test("say who continues whom, with both marks whole", async ({ page }) => {
      await page.goto(`${server.url}/projects/backup`);
      await page.getByTestId("project-import-dropzone").locator("input[type=file]").setInputFiles(file);
      const box = page.getByTestId("import-differences");
      const rows = box.getByTestId("import-difference");
      await expect(rows).toHaveCount(PAIRS.length);
      // The words around the two ends, in the order the page's language puts them.
      const verb = textIn(locale, "importDifferences.link.continues", { from: "|", to: "|" }).split("|")[1]!;
      for (const row of await rows.all()) {
        await expect(row.locator(".import-difference__name")).toContainText(verb);
        await row.locator("button[aria-expanded]").click();
        const texts = await row.locator(".difference-field__text").allTextContents();
        expect(texts).toHaveLength(2);
        for (const text of texts) expect(text).not.toContain("…");
        const hidden = await row
          .locator(".difference-field__text")
          .evaluateAll((all) => all.map((element) => element.scrollHeight - element.clientHeight));
        expect(Math.max(...hidden)).toBeLessThanOrEqual(0);
      }
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`))).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        0,
      );
      if (process.env.WI_SHOTS) {
        // As tall as the list, which a screenshot would else scroll and cut.
        await page.setViewportSize({ width, height: 3200 });
        await box.screenshot({ path: `${process.env.WI_SHOTS}/links-${width}-${locale}.png` });
      }
    });
  });
}
