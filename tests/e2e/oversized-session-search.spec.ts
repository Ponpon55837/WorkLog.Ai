import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { expect, test } from "@playwright/test";
import { WorkIntelligenceStore } from "../../packages/storage/dist/index.js";
import { withAgent } from "./helpers/agent-client.js";
import { startOwnServer, type OwnServer } from "./helpers/own-server.js";

/** Found only in the Session past the size an Agent's search reads: `huge` is its title and `word` fills its summary. */
const WORDS = "word huge";
const NOWHERE = "quagga";
const OVERSIZED_SUMMARY = "word ".repeat(900_000);

let server: OwnServer;
let huge = "";

test.beforeAll(async () => {
  server = await startOwnServer("oversized-search");
  const store = new WorkIntelligenceStore(server.database, { backup: { directory: `${server.database}-backups` } });
  try {
    const root = join(dirname(server.database), "fictional-orchard");
    mkdirSync(root);
    store.updateProject(store.addProject("Fictional orchard", root).id, { status: "tracked" });
    const add = (title: string) => {
      const saved = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `oversized-${title}`,
        title,
        summary: "Fictional.",
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (saved.outcome !== "finalized") throw new Error(saved.outcome);
      return saved.session.id;
    };
    add("small word");
    huge = add("huge");
  } finally {
    store.close();
  }
});
test.afterAll(() => server?.stop());

/** Past what a write accepts, so only a database changed by hand has it. */
function setSummary(summary: string): void {
  const db = new DatabaseSync(server.database);
  try {
    db.prepare("UPDATE sessions SET summary = ? WHERE id = ?").run(summary, huge);
  } finally {
    db.close();
  }
}

const agentSearch = (q: string) => withAgent(server.database, (call) => call("work_read", "work_list_sessions", { q }));

test("REST and the screen find an oversized Session by words only it has, and an Agent is told it was skipped", async ({
  page,
  request,
}) => {
  const absent = await agentSearch(NOWHERE);
  expect(absent.items).toEqual([]);
  expect(absent).not.toHaveProperty("warnings");
  expect(absent).not.toHaveProperty("completeness");

  setSummary(OVERSIZED_SUMMARY);
  const listed = async (query: Record<string, string>) =>
    (await (await request.get(`${server.url}/api/sessions`, { params: { q: WORDS, ...query } })).json()) as {
      items: Array<{ id: string }>;
      pageInfo?: { total: number };
      completeness?: { nextCursor?: string };
    };
  const numbered = await listed({ page: "1", pageSize: "10" });
  expect(numbered.pageInfo?.total).toBe(1);
  expect(numbered.items.map(({ id }) => id)).toEqual([huge]);

  const walked: string[] = [];
  let cursor: string | undefined;
  do {
    const next = await listed({ limit: "1", ...(cursor ? { cursor } : {}) });
    expect(next).not.toHaveProperty("searchSkippedRecords");
    walked.push(...next.items.map(({ id }) => id));
    cursor = next.completeness?.nextCursor;
  } while (cursor);
  expect(walked).toEqual([huge]);

  const skipped = await agentSearch(WORDS);
  expect(skipped.items).toEqual([]);
  expect(skipped.warnings).toEqual([expect.stringContaining("1 record is longer than")]);
  expect(skipped.completeness).toMatchObject({ unresumable: { window: "sessions.searchRowBytes" } });
  expect(skipped).not.toHaveProperty("searchSkippedRecords");

  await page.goto(`${server.url}/sessions?q=${encodeURIComponent(WORDS)}`);
  const rows = page.getByTestId("session-row");
  await expect(rows).toHaveCount(1);
  await rows.getByRole("button", { name: "huge", exact: true }).click();
  await expect(page).toHaveURL(new RegExp(`session=${huge}`));
  await expect(page.locator(".ui-side-panel").getByRole("heading", { name: "huge" })).toBeVisible();
});
