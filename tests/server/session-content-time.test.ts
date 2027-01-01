import { createServer } from "node:http";
import { rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, expect, it } from "vitest";
import { createApiHandler } from "../../apps/server/src/server.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

it("answers 409 with the reason when a Session's content time has no successor", async () => {
  const root = makeTemporaryDirectory("wi-api-content-time-");
  const databasePath = join(root, "work.sqlite");
  const store = new WorkIntelligenceStore(databasePath);
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  cleanups.push(() => {
    server.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  });
  const project = store.addProject("Orchard", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalized = store.finalizeSession({ projectRoot: root, idempotencyKey: "one", title: "One", summary: "One." });
  if (finalized.outcome !== "finalized") throw new Error("Expected finalize");
  const other = new DatabaseSync(databasePath);
  other.prepare("UPDATE sessions SET content_updated_at = '9999-12-31T23:59:59.999Z'").run();
  other.close();
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");

  const response = await fetch(`http://127.0.0.1:${address.port}/api/sessions/${finalized.session.id}/title`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ title: "Edit" }),
  });

  expect(response.status).toBe(409);
  expect(await response.json()).toMatchObject({ code: "conflict", error: expect.stringContaining("無法再修改") });
  expect(store.getSessionById(finalized.session.id)?.title).toBe("One");
});
