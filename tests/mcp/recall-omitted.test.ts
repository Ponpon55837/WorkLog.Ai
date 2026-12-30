// The Agent form of a recall and a search, project-scoped or not, carries what the limit left out.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { indexSearch } from "../helpers/build-projections.js";

const TASK = "kiln glaze crawling";
const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connected() {
  const root = mkdtempSync(join(tmpdir(), "wi-mcp-omitted-"));
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Fictional Kiln", root);
  store.updateProject(project.id, { status: "tracked" });
  for (let index = 0; index < 30; index += 1) {
    store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `s-${index}`,
      title: `Kiln glaze crawling ${index}`,
      summary: "Kiln glaze crawling again.",
    });
  }
  for (let index = 0; index < 12; index += 1) {
    store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: `k-${index}`,
        kind: "gotcha",
        title: `Dust rule ${index}`,
        body: `Glaze crawls in a kiln ${index}.`,
      },
      "agent",
    );
  }
  indexSearch(store.databaseHandle);
  const server = createWorkIntelligenceMcpServer(store, "9.9.9-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "recall-omitted-test", version: "1.0.0" });
  const [near, far] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(far), client.connect(near)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  const call = async (operation: string, input: Record<string, unknown>) => {
    const { content } = await client.callTool({ name: "work_read", arguments: { operation, arguments: input } });
    return JSON.parse((content as Array<{ text: string }>)[0]!.text) as {
      hits: Array<{ type: string }>;
      omitted?: Array<{ section: string; count: number; readWith: string }>;
    };
  };
  return { call, root };
}

const counts = (answer: { omitted?: Array<{ section: string; count: number }> }) =>
  Object.fromEntries((answer.omitted ?? []).map(({ section, count }) => [section, count]));

describe("what the Agent is told a recall or a search left out", () => {
  it.each([true, false])("counts the matches past the limit (project scope %s)", async (scoped) => {
    const { call, root } = await connected();
    const scope = scoped ? { projectRoot: root } : {};
    const recall = await call("work_recall", { q: TASK, ...scope });
    const search = await call("work_search", { q: TASK, ...scope });

    const shown = (type: string) => recall.hits.filter((hit) => hit.type === type).length;
    expect(counts(recall)).toEqual({ sessions: 30 - shown("session"), knowledge: 12 - shown("knowledge") });
    expect(counts(search)).toEqual({ sessions: 10 });
  });

  it("reads one type, as readWith names it", async () => {
    const { call, root } = await connected();
    const recall = await call("work_recall", { q: TASK, projectRoot: root, types: ["knowledge"], limit: 30 });

    expect(recall.hits).toHaveLength(12);
    expect(recall.hits.every((hit) => hit.type === "knowledge")).toBe(true);
    expect(recall.omitted).toBeUndefined();
  });
});
