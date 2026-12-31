// The decisions and notes of work_get_report as an Agent reads them, against the Web's lists of the same period. What a
// report counts is in tests/storage/report-decisions.test.ts.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { at, fixture } from "../helpers/repro-fixture.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface AgentReport {
  decisions: { total: number; items: Array<Record<string, unknown> & { id: string; reviewStatus: string }> };
  notes: { total: number; items: Array<{ summary: string }> };
  projection: { budgetOmitted: Record<string, number> };
}

async function world(works: number) {
  const f = fixture();
  const owner = f.project("orchard");
  for (let day = 0; day < works; day += 1) {
    const saved = f.store.finalizeSession({
      projectRoot: owner.root,
      idempotencyKey: `work-${day}`,
      title: `Work ${day}`,
      summary: "Synthetic work.",
      completedAt: at(day),
      workSummary: {
        outcomes: [],
        scope: [],
        decisions: [
          { text: `Chosen ${day}`, origin: "user_requested" },
          { text: `Waiting ${day}`, origin: "agent_autonomous" },
        ],
        verification: [],
        nextSteps: [],
      },
      changedFiles: [],
      verification: { status: "passed" },
      events: [{ type: "note", summary: `Note ${day}`, occurredAt: at(day) }],
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  }
  const server = createWorkIntelligenceMcpServer(f.store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "report-decisions-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  const api: Server = createServer(createApiHandler(f.store));
  await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
  cleanups.push(
    () => new Promise((resolve) => api.close(resolve)),
    () => client.close(),
  );
  const period = { from: "2026-01-01", to: "2026-03-31", projectId: owner.id };
  const agent = async (view: "agent" | "full") => {
    const result = await client.callTool({
      name: "work_read",
      arguments: { operation: "work_get_report", arguments: { ...period, view } },
    });
    return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as AgentReport;
  };
  const web = async (list: string) => {
    const { port } = api.address() as AddressInfo;
    const answer = await fetch(
      `http://127.0.0.1:${port}/api/reports/lists/${list}?${new URLSearchParams({ period: "day", ...period })}`,
    );
    return ((await answer.json()) as { total: number }).total;
  };
  return { agent, web };
}

describe("work_get_report's decisions and notes", () => {
  it.each(["agent", "full"] as const)("are the Web's numbers in view %s, each under its own name", async (view) => {
    const { agent, web } = await world(30);
    const { decisions, notes, projection } = await agent(view);
    expect(decisions.total).toBe((await web("pendingDecisions")) + (await web("decidedDecisions")));
    expect(decisions.total).toBe(60);
    expect(decisions.items.length + (projection?.budgetOmitted.decisions ?? 0)).toBe(20);
    expect(decisions.items[0]).toMatchObject({
      text: expect.stringMatching(/^(Chosen|Waiting) 29$/),
      sessionTitle: "Work 29",
      sessionId: expect.any(String),
      origin: expect.any(String),
      reviewStatus: expect.any(String),
    });
    expect(new Set(decisions.items.map(({ reviewStatus }) => reviewStatus))).toEqual(new Set(["pending", "confirmed"]));
    expect(notes.total).toBe(30);
    expect(notes.items.map(({ summary }) => summary)).toEqual(
      [29, 28, 27, 26, 25, 24, 23, 22].map((day) => `Note ${day}`),
    );
  });
});
