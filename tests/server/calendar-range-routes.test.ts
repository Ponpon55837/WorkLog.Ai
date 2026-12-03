import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import { calendarRangeIssue } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { createApiHandler } from "../../apps/server/src/server.js";

const resources: Array<{ server: Server; store: WorkIntelligenceStore }> = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const { server, store } of resources.splice(0)) {
    await new Promise<void>((resolve) => server.close(() => resolve()));
    store.close();
  }
});

async function startApi(): Promise<{ store: WorkIntelligenceStore; get: (path: string) => Promise<Response> }> {
  const store = new WorkIntelligenceStore(":memory:");
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  resources.push({ server, store });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  return { store, get: (path) => fetch(`http://127.0.0.1:${address.port}${path}`) };
}

describe("REST calendar ranges", () => {
  it("refuses a range that is out of order once its default end is filled, instead of failing inside the read", async () => {
    // Before F4 the schema checked only the ends it was sent; the store filled `to` with today and threw (500).
    const { get } = await startApi();
    const response = await get("/api/insights/timeline?from=2999-01-01&timeZone=UTC");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ details: { fieldErrors: { to: [expect.any(String)] } } });
  });

  it("refuses a continued page that does not send its first page's range", async () => {
    const { get } = await startApi();
    const response = await get("/api/insights/timeline?timeZone=UTC&cursor=abc");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ details: { fieldErrors: { from: [expect.any(String)] } } });
  });

  it("answers a range the store refuses as a bad request on every validated route", async () => {
    const { store, get } = await startApi();
    vi.spyOn(store, "getTimeline").mockReturnValue(
      calendarRangeIssue("too_long", "from", "This range covers at most 366 days."),
    );
    const response = await get("/api/insights/timeline?from=2026-01-01&to=2026-01-31&timeZone=UTC");
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({
      error: "This range covers at most 366 days.",
      details: { field: "from", issue: "too_long" },
    });
  });
});
