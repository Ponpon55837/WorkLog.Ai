import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { afterAll, beforeAll, vi } from "vitest";
import { createApiHandler } from "../../apps/server/src/server.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { describeFinalizeRetries, type Entry } from "../helpers/finalize-retry-contract.js";

async function openEntry(databasePath: string): Promise<Entry> {
  const store = new WorkIntelligenceStore(databasePath);
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as AddressInfo;
  return {
    store,
    send: async (input) => {
      const response = await fetch(`http://127.0.0.1:${port}/api/work/finalize`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(input),
      });
      const body = (await response.json()) as Record<string, unknown>;
      return response.ok ? { answer: body } : { refused: body };
    },
    close: async () => {
      const closed = new Promise((resolve) => server.close(resolve));
      server.closeAllConnections();
      await closed;
      store.close();
    },
  };
}

beforeAll(() => {
  // The API logs each failure the sweep causes.
  vi.spyOn(console, "error").mockImplementation(() => undefined);
});
afterAll(() => vi.restoreAllMocks());

describeFinalizeRetries("the REST API", openEntry);
