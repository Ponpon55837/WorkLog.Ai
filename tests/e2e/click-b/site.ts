// A server of its own per test, filled through the storage package. Synthetic data only.
import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Locator, Page } from "@playwright/test";
import { WorkIntelligenceStore } from "../../../packages/storage/dist/index.js";
import { betweenPolls } from "../../helpers/waits.js";
import { startOwnServer, type OwnServer } from "../helpers/own-server.js";

type Finalize = Parameters<WorkIntelligenceStore["finalizeSession"]>[0];

export interface Site {
  server: OwnServer;
  store: WorkIntelligenceStore;
  root: string;
  projectId: string;
}

export const openStore = (path: string): WorkIntelligenceStore =>
  new WorkIntelligenceStore(path, { backup: { directory: `${path}-backups` } });

export async function openSite(name: string): Promise<Site> {
  const server = await startOwnServer(`click-b-${name}`);
  const store = openStore(server.database);
  const root = join(dirname(server.database), "orchard");
  mkdirSync(root);
  const projectId = store.addProject("Fictional orchard", root).id;
  store.updateProject(projectId, { status: "tracked" });
  return { server, store, root, projectId };
}

export async function closeSite(site: Site): Promise<void> {
  site.store.close();
  await site.server.stop();
}

/** The rows as they are stored, not as a list of the App reads them. */
export function rows(
  site: Site,
  table: "session_decisions" | "knowledge" | "knowledge_candidates" | "outstanding_items",
) {
  return site.store.exportProjectData({ projectIds: [site.projectId] }).tables[table];
}

/** Saves one finished Session and answers its id. */
export function addSession(site: Site, title: string, more: Partial<Finalize> = {}): string {
  const saved = site.store.finalizeSession({
    projectRoot: site.root,
    idempotencyKey: title,
    title,
    summary: "Fictional work.",
    changedFiles: [],
    verification: { status: "passed" },
    ...more,
  });
  if (saved.outcome !== "finalized") throw new Error(`Expected a Session, got ${saved.outcome}`);
  return saved.session.id;
}

/** Saves one rule, in place of another when that one is named, and answers its id. */
export function addRule(site: Site, title: string, supersedesId?: string): string {
  const input = { projectRoot: site.root, idempotencyKey: title, kind: "pattern" as const, title, body: "Made up." };
  const saved = site.store.recordKnowledge({ ...input, ...(supersedesId ? { supersedesId } : {}) }, "agent");
  if (!("knowledge" in saved)) throw new Error(`Expected a rule, got ${saved.outcome}`);
  return saved.knowledge.id;
}

/** Whether a button that takes a press is at this spot now. */
const canPress = (page: Page, x: number, y: number): Promise<boolean> =>
  page.evaluate(
    ([left, top]) => {
      const button = document.elementFromPoint(left!, top!)?.closest("button");
      return Boolean(button && !button.disabled && button.getAttribute("aria-disabled") !== "true");
    },
    [x, y],
  );

/**
 * A double click by a hand: the second half comes once the screen has answered the first one (`between`), and lands on
 * the same spot. The browser counts it as the second click of the two (`detail` 2).
 */
export async function doubleClickByHand(page: Page, button: Locator, between: () => Promise<void>): Promise<void> {
  const box = await button.boundingBox();
  if (!box) throw new Error("The button is not on screen.");
  const [x, y] = [box.x + box.width / 2, box.y + box.height / 2];
  await page.mouse.click(x, y);
  await between();
  // A screen that locks the spot is right too: the press then comes anyway, and has to do nothing.
  for (let look = 0; look < 40 && !(await canPress(page, x, y)); look += 1) await betweenPolls(25);
  // `mouse.click` with a count of 2 would press twice more.
  await page.mouse.down({ clickCount: 2 });
  await page.mouse.up({ clickCount: 2 });
}
