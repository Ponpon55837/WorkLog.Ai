import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test, type Page } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { tt } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

/** Two works of one title: a confirmation names the one that was clicked, not only the title they share. */

const TITLE = "Fix the login";

let server: OwnServer;
let store: WorkIntelligenceStore;
let hub: string;
let twins: string[];

const panelOf = (page: Page) => page.locator(`.ui-side-panel[aria-label="${tt("session.sessionDetails")}"]`);

test.beforeEach(async () => {
  server = await startOwnServer("record-dialog-marks");
  store = new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });
  const root = join(dirname(server.database), "hive");
  mkdirSync(root);
  store.updateProject(store.addProject("Hive", root).id, { status: "tracked" });
  const finalize = (key: string, title: string, completedAt: string) => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title,
      summary: "Synthetic.",
      completedAt,
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error("Expected a Session");
    return saved.session.id;
  };
  hub = finalize("hub", "Sort the orchard list", "2026-03-09T09:00:00.000Z");
  twins = [finalize("first", TITLE, "2026-03-02T09:00:00.000Z"), finalize("second", TITLE, "2026-03-04T15:30:00.000Z")];
  for (const id of twins)
    store.linkSessions({ sessionId: hub, relatedSessionId: id, linked: true, relation: "related" }, "web");
});

test.afterEach(async () => {
  store.close();
  await server.stop();
});

const linked = () => {
  const answer = store.listSessionLinks({ sessionId: hub });
  if (answer.outcome !== "session_links_page") throw new Error("Expected links");
  return answer.items.map((link) => link.sessionId);
};

test("removing a link says which of two same-titled works it is to, and removes that one", async ({ page }) => {
  await page.goto(`${server.url}/sessions?session=${hub}`);
  const panel = panelOf(page);
  await panel.getByTestId("session-links").locator("summary").click();
  const rows = panel.getByTestId("session-links").locator(".session-panel__item:has(time)");
  await expect(rows).toHaveCount(2);
  const times = await rows.locator("time").evaluateAll((all) => all.map((time) => time.getAttribute("title")!));
  expect(times[0]).not.toBe(times[1]);
  await rows
    .nth(1)
    .getByRole("button", { name: tt("session.removeLink") })
    .click();
  const dialog = page.getByRole("dialog", { name: tt("session.removeThisLink") });
  await expect(dialog).toContainText(times[1]!);
  await expect(dialog).not.toContainText(times[0]!);
  await dialog.getByRole("button", { name: tt("common.remove") }).click();
  await expect(rows).toHaveCount(1);
  // The second row is the later work, so the earlier one is what is left.
  expect(linked()).toEqual([twins[0]]);
});

test("voiding, restoring and deleting name the work with its time", async ({ page }) => {
  await page.goto(`${server.url}/sessions?session=${twins[0]}`);
  const panel = panelOf(page);
  await panel.getByRole("button", { name: tt("session.moreActions") }).click();
  await page.getByRole("menuitem", { name: tt("session.voidSession") }).click();
  const voiding = page.getByRole("dialog", { name: tt("session.voidSession") });
  // The mark is the title followed by the date the work was completed.
  const named = new RegExp(`${TITLE}.*2026.*3.*2`);
  await expect(voiding).toContainText(named);
  await voiding.getByLabel(tt("session.reasonLabel")).fill("Synthetic.");
  await voiding.getByRole("button", { name: tt("common.void"), exact: true }).click();

  await panel.getByRole("button", { name: tt("session.restore") }).click();
  const restoring = page.getByRole("dialog", { name: tt("session.restoreThisSession") });
  await expect(restoring).toContainText(named);
  await restoring.getByRole("button", { name: tt("common.cancel") }).click();

  await panel.getByRole("button", { name: tt("session.deletePermanently") }).click();
  await expect(page.getByRole("dialog", { name: tt("session.deleteSessionPermanently") })).toContainText(named);
});
