// The report page and its lists over REST: page by page with the period's total, refusals and masked failures (#659).
import { createServer, type Server } from "node:http";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ReportListPage, ReportPage } from "../../packages/core/src/index.js";
import type { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { seedPeriod } from "../helpers/report-period.js";
import { fixture } from "../helpers/repro-fixture.js";

const JANUARY = "period=month&date=2030-01-15&timeZone=UTC";
const SESSIONS = 201;
const servers: Server[] = [];

afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) await new Promise((resolve) => server.close(resolve));
});

async function serve(store: WorkIntelligenceStore) {
  const server = createServer(createApiHandler(store));
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("The test API did not expose a TCP address.");
  return async (path: string) => {
    const response = await fetch(`http://127.0.0.1:${address.port}/api/reports${path}`);
    return { status: response.status, body: (await response.json()) as unknown };
  };
}

describe("the lists of a report over REST", () => {
  it("reads on from the page's first rows to the last Session of the period, and refuses the cursor once it changed", async () => {
    const f = fixture();
    const seed = seedPeriod(f, SESSIONS);
    const get = await serve(f.store);
    const report = (await get(`?${JANUARY}`)).body as ReportPage;
    expect(report.totals.sessions).toBe(SESSIONS);
    expect(report.lists.sessions.total).toBe(SESSIONS);

    const ids = report.sessions.map(({ id }) => id);
    const first = encodeURIComponent(report.lists.sessions.nextCursor!);
    for (let next: string | undefined = report.lists.sessions.nextCursor; next;) {
      const { status, body } = await get(`/lists/sessions?${JANUARY}&cursor=${encodeURIComponent(next)}`);
      expect(status).toBe(200);
      const page = body as ReportListPage<"sessions">;
      ids.push(...page.items.map(({ id }) => id));
      next = "nextCursor" in page.completeness ? page.completeness.nextCursor : undefined;
    }
    expect(ids).toHaveLength(SESSIONS);
    expect(new Set(ids).size).toBe(SESSIONS);

    f.finalize(seed.projects[0]!, "later", { completedAt: "2030-01-20T00:00:00.000Z", files: [] });
    expect(await get(`/lists/sessions?${JANUARY}&cursor=${first}`)).toEqual({
      status: 200,
      body: { outcome: "invalid_cursor", reason: "data_changed" },
    });
  });

  it("answers bad queries with 400 and a project that is not tracked with a skip", async () => {
    const f = fixture();
    const get = await serve(f.store);
    for (const path of [
      `/lists/unknown?${JANUARY}`,
      `/lists/sessions?period=month&timeZone=Mars/Base`,
      `/lists/evidence?${JANUARY}&evidenceKind=unknown`,
    ]) {
      expect((await get(path)).status, path).toBe(400);
    }
    expect(await get(`/lists/sessions?${JANUARY}&projectId=unknown`)).toMatchObject({
      status: 200,
      body: { outcome: "skipped" },
    });
  });

  it("says nothing of an unexpected failure's cause", async () => {
    const f = fixture();
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(f.store, "getReportList").mockImplementation(() => {
      throw new Error("secret path");
    });
    const { status, body } = await (await serve(f.store))(`/lists/sessions?${JANUARY}`);
    expect(status).toBe(500);
    expect(JSON.stringify(body)).not.toContain("secret path");
  });
});
