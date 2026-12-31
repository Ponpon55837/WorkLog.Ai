import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { AxeBuilder } from "@axe-core/playwright";
import { expect, test } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { textIn } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

/** Links of two works of one title: each row says who continues whom, and no mark of an end is cut away. */

const LONG = "Recalibrate the honey extractor drum and its overflow sensor before the late summer harvest ".repeat(3);
// Title of both ends, the two times their work was completed, and what the file's copy does while this one stays related.
const PAIRS = [
  ["Fix the login", "2026-03-02T09:00:00.000Z", "2026-03-04T15:30:00.000Z", "continues"],
  ["Sort the orchard list", "2026-03-05T10:00:00.000Z", "2026-03-05T10:00:00.000Z", "continues"],
  [LONG.trim(), "2026-03-06T08:00:00.000Z", "2026-03-07T11:00:00.000Z", "continues"],
  ["Mend the smoker", "2026-03-08T09:00:00.000Z", "2026-03-09T09:00:00.000Z", "reversed"],
  ["Label the frames", "2026-03-10T09:00:00.000Z", "2026-03-11T09:00:00.000Z", "removed"],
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
  const pairs = PAIRS.map(([title, earlier, later, change], pair) => {
    const ids = [earlier, later].map((completedAt, index) => {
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
    return { ends: { sessionId: ids[0]!, relatedSessionId: ids[1]!, linked: true }, change };
  });
  const everything = (store: WorkIntelligenceStore) => store.exportProjectData({ projectIds: [projectId] });
  for (const { ends } of pairs) here.linkSessions({ ...ends, relation: "related" }, "web");
  const there = open(join(dirname(server.database), "there.sqlite"));
  there.importProjectData({ bundle: everything(here), strategy: "newer-wins" });
  there.updateProject(projectId, { status: "tracked" });
  for (const { ends, change } of pairs) {
    here.linkSessions({ ...ends, relation: "continues" }, "web");
    // Reversed: this computer keeps "continues", and the file has it the other way round.
    if (change !== "reversed") here.linkSessions({ ...ends, relation: "related" }, "web");
    if (change === "removed") there.linkSessions({ ...ends, relation: "related", linked: false }, "web");
    else {
      const { sessionId, relatedSessionId } = ends;
      const turned = { ...ends, sessionId: relatedSessionId, relatedSessionId: sessionId };
      there.linkSessions({ ...(change === "reversed" ? turned : ends), relation: "continues" }, "web");
    }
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
        const cards = row.locator(".import-copy");
        const texts = await cards.allTextContents();
        expect(texts).toHaveLength(2);
        for (const text of texts) expect(text).not.toContain("…");
        const hidden = await cards.evaluateAll((all) =>
          all.map((element) => element.scrollHeight - element.clientHeight),
        );
        expect(Math.max(...hidden)).toBeLessThanOrEqual(0);
      }
      const rowOf = (title: string) => rows.filter({ hasText: title });
      // Only the removed pair has no copy that continues the other.
      for (const [title, , , change] of PAIRS.filter(([, , , change]) => change !== "removed")) {
        await expect(rowOf(title).getByRole("radiogroup"), change).toHaveAccessibleName(new RegExp(verb));
      }
      const removed = textIn(locale, "importDifferences.linkRemoved");
      await expect(rowOf("Label the frames").locator(".import-copy").nth(1)).toContainText(removed);
      await expect(rowOf("Label the frames").locator(".import-copy").nth(0)).not.toContainText(removed);
      // Same relation, turned around: the times are what is marked, in each card's order.
      const marked = rowOf("Mend the smoker").locator(".import-copy mark");
      await expect(marked).toHaveCount(4);
      const [first, second, third, fourth] = await marked.allTextContents();
      expect([third, fourth]).toEqual([second, first]);
      // The card the import takes follows the choice.
      const row = rowOf("Mend the smoker");
      for (const [side, card] of [
        ["local", 0],
        ["file", 1],
      ] as const) {
        const radio = row.getByRole("radio", { name: textIn(locale, `importDifferences.${side}`), exact: true });
        await radio.focus();
        await page.keyboard.press("Space");
        await expect(radio).toBeChecked();
        await expect(row.locator(".import-copy.is-used")).toHaveCount(1);
        await expect(row.locator(".import-copy").nth(card)).toContainText(textIn(locale, "importDifferences.willUse"));
      }
      const { violations } = await new AxeBuilder({ page }).analyze();
      expect(violations.flatMap(({ id, nodes }) => nodes.map(({ html }) => `${id}: ${html}`))).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(
        0,
      );
      if (process.env.WI_SHOTS) {
        // As tall as the list, which a screenshot would else scroll and cut.
        await page.setViewportSize({ width, height: 4400 });
        await box.screenshot({ path: `${process.env.WI_SHOTS}/links-${width}-${locale}.png` });
      }
    });
  });
}
