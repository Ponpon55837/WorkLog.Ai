import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { expect, test } from "@playwright/test";
import { isAttentionItemGroup } from "../../packages/core/dist/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { tt } from "./helpers/i18n.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

const PAGE = "architecture";
const UNTOLD = 7;

let server: OwnServer;

test.beforeAll(async () => {
  test.setTimeout(120_000);
  server = await startOwnServer("attention-undetermined");
  const store = new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });
  try {
    const projectRoot = join(dirname(server.database), "orchard");
    mkdirSync(projectRoot);
    const project = store.addProject("Orchard Planner", projectRoot);
    store.updateProject(project.id, { status: "tracked" });
    const finish = (key: string, changedFiles?: string[]) => {
      const result = store.finalizeSession({
        projectRoot,
        idempotencyKey: key,
        title: `Fictional ${key}`,
        summary: "Fictional work.",
        ...(changedFiles ? { changedFiles } : {}),
        verification: { status: "passed" },
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      });
      if (result.outcome !== "finalized") throw new Error(result.outcome);
      return result.session.id;
    };
    // One source names no files, so no later work with other files can be told from what the page is about.
    const sourceSessionIds = [finish("trellis", ["src/trellis.ts"]), finish("unnamed files")];
    store.requestKnowledgePageUpdate({ projectRoot, slug: PAGE });
    const context = store.getKnowledgePageContext({ projectRoot, slug: PAGE });
    if (context.outcome !== "knowledge_page_context") throw new Error(context.outcome);
    store.saveKnowledgePage({
      projectRoot,
      slug: PAGE,
      idempotencyKey: "page",
      reviewToken: context.reviewToken,
      sections: [{ heading: "Trellis", content: "Fictional rule.", sourceSessionIds }],
    });
    store.requestKnowledgePageUpdate({ projectRoot, slug: PAGE });
    const listed = store.getAttention({ projectId: project.id, kind: "knowledge_page", limit: 1 });
    if (listed.outcome !== "attention") throw new Error(listed.outcome);
    const [reminder] = listed.items;
    if (!reminder || isAttentionItemGroup(reminder)) throw new Error("The page's reminder is not listed.");
    const hidden = store.updateAttentionPreference({
      projectId: project.id,
      kind: "knowledge_page",
      sourceId: reminder.sourceId,
      sourceRevision: reminder.sourceRevision,
      expectedRevision: reminder.preference?.revision ?? 0,
      action: "hide",
    });
    expect(hidden.outcome).toBe("attention_preference");
    for (let at = 0; at < UNTOLD; at += 1) finish(`later work ${at}`, [`docs/note-${at}.md`]);
  } finally {
    store.close();
  }
});
test.afterAll(() => server?.stop());

for (const [width, height] of [
  [1440, 900],
  [390, 844],
] as const)
  test(`a hidden reminder says how many records could not be told at ${width} @cross-browser`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${server.url}/dashboard?attentionView=suppressed`);
    // A phone folds the facts until they are asked for.
    if (width < 700) await page.getByText(tt("attention.readMore")).click();
    await expect(
      page.getByText(tt("attention.relatedUndeterminedCount", { count: UNTOLD })).filter({ visible: true }),
    ).toBeVisible();
  });
