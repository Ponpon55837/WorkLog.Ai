import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function world() {
  const root = mkdtempSync(join(tmpdir(), "wi-report-range-"));
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Synthetic range project", root);
  store.updateProject(project.id, { status: "tracked" });
  const record = (key: string, completedAt: string) => {
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: key,
      summary: "Synthetic.",
      changedFiles: [],
      completedAt,
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
    return saved.session.id;
  };
  const inside = record("inside", "2026-03-10T12:00:00.000Z");
  record("outside", "2026-05-10T12:00:00.000Z");
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "report-request-range-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  const contract = await client.readResource({
    uri: "work-intelligence://agent/tool-contracts/work_request_report_synthesis",
  });
  const dispatcher = (contract.contents[0] as { text: string }).text.match(/Dispatcher: (\w+)/)![1]!;
  const request = async (args: Record<string, unknown>) => {
    const result = await client.callTool({
      name: dispatcher,
      arguments: { operation: "work_request_report_synthesis", arguments: args },
    });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    return { failed: result.isError === true, text };
  };
  const answer = async (args: Record<string, unknown>) => JSON.parse((await request(args)).text);
  const stored = () => {
    const listed = store.listReportSynthesisRequests({});
    if (listed.outcome !== "report_synthesis_requests") throw new Error(listed.outcome);
    return listed.requests;
  };
  return { store, root, projectId: project.id, inside, request, answer, stored };
}

const march = { period: "custom", from: "2026-03-01", to: "2026-03-31" };

describe("A report request made over MCP keeps its dates", () => {
  it.each(["projectRoot", "projectId", "both"] as const)("creates a custom interval scoped by %s", async (scope) => {
    const { root, projectId, inside, answer, stored } = await world();
    const created = await answer({
      ...march,
      ...(scope !== "projectId" ? { projectRoot: root } : {}),
      ...(scope !== "projectRoot" ? { projectId } : {}),
    });
    expect(created).toMatchObject({ outcome: "report_synthesis_request", duplicate: false });
    expect(stored()).toMatchObject([
      {
        period: "custom",
        projectId,
        range: { from: march.from, to: march.to },
        sourceSessionIds: [inside],
      },
    ]);
  });

  it("answers the same request for a key sent again, and refuses the key for another interval", async () => {
    const { root, answer, stored } = await world();
    const args = { ...march, projectRoot: root, idempotencyKey: "march" };
    const first = await answer(args);
    expect(await answer(args)).toMatchObject({ duplicate: true, request: { id: first.request.id } });
    expect(await answer({ ...args, to: "2026-03-30" })).toMatchObject({ outcome: "idempotency_conflict" });
    expect(stored()).toHaveLength(1);
  });

  it("lets the dates given with a named period make it custom, as the Web request does", async () => {
    const { root, answer, stored } = await world();
    await answer({ period: "week", from: march.from, to: march.to, projectRoot: root });
    expect(stored()).toMatchObject([{ period: "custom", range: { from: march.from, to: march.to } }]);
  });

  it.each([
    ["only from", { period: "custom", from: "2026-03-01" }],
    ["only to", { period: "custom", to: "2026-03-31" }],
    ["reversed dates", { period: "custom", from: "2026-03-31", to: "2026-03-01" }],
    ["more than 366 days", { period: "custom", from: "2025-01-01", to: "2026-03-31" }],
  ])("refuses %s and creates nothing", async (_name, args) => {
    const { root, request, stored } = await world();
    expect((await request({ ...args, projectRoot: root })).failed).toBe(true);
    expect(stored()).toEqual([]);
  });
});
