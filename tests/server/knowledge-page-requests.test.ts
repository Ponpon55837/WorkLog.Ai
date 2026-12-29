import { createServer, type Server } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import type { KnowledgePageRecord } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createApiHandler } from "../../apps/server/src/server.js";

const resources: Array<{ server: Server; store: WorkIntelligenceStore; root: string }> = [];

type Answer = { outcome: string; answered: number; page: KnowledgePageRecord };

async function startFixture() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-api-page-requests-"));
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Page request API fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve, reject) => {
    server.once("error", reject);
    server.listen(0, "127.0.0.1", resolve);
  });
  resources.push({ server, store, root });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  const send = async <T>(method: string, path: string, body?: unknown): Promise<{ status: number; body: T }> => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/knowledge-pages${path}`, {
      method,
      ...(body === undefined ? {} : { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as T };
  };
  /** The page as the Web page shows it when it is opened. */
  const open = async (): Promise<KnowledgePageRecord> =>
    (await send<{ items: KnowledgePageRecord[] }>("GET", "")).body.items[0]!;
  return {
    store,
    projectId: project.id,
    send,
    open,
    ask: async () =>
      (await send<{ page: KnowledgePageRecord }>("POST", "/update-requests", { projectRoot: root, slug: "pitfalls" }))
        .body.page,
  };
}

function seen(page: KnowledgePageRecord): string[] {
  return (page.updateRequests ?? []).map(({ id }) => id);
}

afterEach(async () => {
  for (const { server, store, root } of resources.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});

describe("update requests of a Knowledge page through the Web API", () => {
  it.each(["checked", "cancelled"])(
    "POST request-answers (%s) answers the requests it names and no later one",
    async (answer) => {
      const { send, open, ask } = await startFixture();
      await ask();
      const opened = await open();
      const later = seen(await ask()).filter((id) => !seen(opened).includes(id));

      const answered = await send<Answer>("POST", `/${opened.id}/request-answers`, {
        answer,
        requestIds: seen(opened),
      });

      expect(answered).toMatchObject({
        status: 200,
        body: { outcome: "knowledge_page_requests_answered", answered: 1, page: { version: 0 } },
      });
      expect(seen(answered.body.page)).toEqual(later);
      expect(seen(await open())).toEqual(later);
      // Sent again after a lost response, it has nothing left to answer.
      const again = await send<Answer>("POST", `/${opened.id}/request-answers`, { answer, requestIds: seen(opened) });
      expect(again.body).toMatchObject({ outcome: "knowledge_page_requests_answered", answered: 0 });
      expect(seen(again.body.page)).toEqual(later);
    },
  );

  it("PATCH answers the requests the editor showed when it opened, and none without them", async () => {
    const { send, open, ask } = await startFixture();
    await ask();
    const opened = await open();
    const sections = [{ heading: "Moorings", content: "資料不足", sourceSessionIds: [] }];
    const unnamed = await send<{ page: KnowledgePageRecord }>("PATCH", `/${opened.id}`, { sections });
    expect(seen(unnamed.body.page)).toEqual(seen(opened));

    const later = seen(await ask()).filter((id) => !seen(opened).includes(id));
    const named = await send<{ page: KnowledgePageRecord }>("PATCH", `/${opened.id}`, {
      sections,
      baseVersion: 1,
      seenRequestIds: seen(opened),
    });
    expect(named.body.page.version).toBe(2);
    expect(seen(named.body.page)).toEqual(later);
  });

  it("refuses a malformed answer, and says when the page is missing or its project is not tracked", async () => {
    const { store, projectId, send, open, ask } = await startFixture();
    await ask();
    const page = await open();
    const valid = { answer: "checked", requestIds: seen(page) };
    for (const body of [
      {},
      { ...valid, answer: "done" },
      { ...valid, requestIds: [] },
      { ...valid, requestIds: [""] },
      { ...valid, extra: true },
    ]) {
      expect((await send("POST", `/${page.id}/request-answers`, body)).status).toBe(400);
    }
    expect((await send("POST", "/no-such-page/request-answers", valid)).body).toMatchObject({ outcome: "not_found" });
    store.updateProject(projectId, { status: "paused" });
    expect((await send("POST", `/${page.id}/request-answers`, valid)).body).toMatchObject({ outcome: "skipped" });
    store.updateProject(projectId, { status: "tracked" });
    expect(seen(await open())).toEqual(seen(page));
  });
});
