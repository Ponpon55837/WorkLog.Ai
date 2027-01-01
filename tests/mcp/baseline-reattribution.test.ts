import { execFileSync } from "node:child_process";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) {
    await cleanup();
  }
});

type Receipt = {
  outcome: string;
  duplicate: boolean;
  session: { id: string; changedFiles?: string[] };
  counts?: { baselineExcluded?: number; baselineReattributed?: number };
};

function git(cwd: string, ...args: string[]): void {
  execFileSync("git", ["-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args], {
    cwd,
    stdio: "ignore",
  });
}

async function connectTo(store: WorkIntelligenceStore): Promise<Client> {
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  return client;
}

async function setup() {
  const root = makeTemporaryDirectory("work-intelligence-mcp-baseline-");
  git(root, "init", "-q");
  git(root, "config", "commit.gpgsign", "false");
  writeFileSync(join(root, "a.ts"), "export const a = 0;\n");
  writeFileSync(join(root, "b.ts"), "export const b = 0;\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "initial");
  const store = new WorkIntelligenceStore(":memory:");
  store.updateProject(store.addProject("Baseline MCP project", root).id, { status: "tracked" });
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
  );
  const payload = (extra: Record<string, unknown>) => ({
    projectRoot: root,
    idempotencyKey: "baseline-mcp-1",
    title: "Baseline MCP",
    summary: "Baseline MCP summary.",
    workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
    ...extra,
  });
  const finalize = async (client: Client, args: Record<string, unknown>): Promise<Receipt> => {
    const result = await client.callTool({
      name: "work_write_idempotent",
      arguments: { operation: "work_finalize_session", arguments: args },
    });
    const [content] = result.content as Array<{ type: string; text: string }>;
    return JSON.parse(content?.text ?? "null") as Receipt;
  };
  return { root, store, payload, finalize, client: await connectTo(store) };
}

describe("finalize with baselineReEditedFiles", () => {
  it("keeps a baseline path the Agent edited again, across an MCP restart, and replays the receipt", async () => {
    const { root, store, payload, finalize, client } = await setup();
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
    writeFileSync(join(root, "b.ts"), "export const b = 1;\n");
    const started = await finalize(
      client,
      payload({ verification: { status: "in_progress" }, baselineChangedFiles: ["a.ts", "b.ts"] }),
    );
    expect(started.outcome).toBe("finalized");
    expect(
      store
        .getSessionDetail(started.session.id)
        ?.events.some((event) => event.details?.field === "baselineFingerprint"),
    ).toBe(true);

    writeFileSync(join(root, "a.ts"), "export const a = 2;\n");
    writeFileSync(join(root, "c.ts"), "export const c = 1;\n");
    const restarted = await connectTo(store);
    const completion = payload({
      changedFiles: ["a.ts", "b.ts", "c.ts"],
      baselineChangedFiles: ["a.ts", "b.ts"],
      baselineReEditedFiles: ["a.ts"],
    });
    const receipt = await finalize(restarted, completion);

    expect(receipt.counts).toMatchObject({ baselineExcluded: 1, baselineReattributed: 1 });
    expect(store.getSessionById(receipt.session.id)).toMatchObject({
      changedFiles: ["a.ts", "c.ts"],
      changedFileChanges: expect.arrayContaining([
        { path: "a.ts", status: "modified" },
        { path: "c.ts", status: "added" },
      ]),
    });
    const events = store.getSessionDetail(receipt.session.id)?.events ?? [];
    expect(events.some((event) => event.details?.field === "baselineFingerprint")).toBe(false);
    expect(JSON.stringify(events)).not.toMatch(/\b[0-9a-f]{64}\b/);

    const replay = await finalize(restarted, completion);
    expect(replay.duplicate).toBe(true);
    expect(replay.counts).toEqual(receipt.counts);
  });

  it("excludes every baseline path for a caller that sends no claim", async () => {
    const { root, payload, finalize, client, store } = await setup();
    writeFileSync(join(root, "a.ts"), "export const a = 1;\n");
    await finalize(client, payload({ verification: { status: "in_progress" }, baselineChangedFiles: ["a.ts"] }));
    writeFileSync(join(root, "a.ts"), "export const a = 2;\n");

    const receipt = await finalize(client, payload({ changedFiles: ["a.ts"], baselineChangedFiles: ["a.ts"] }));

    expect(receipt.counts?.baselineExcluded).toBe(1);
    expect(receipt.counts?.baselineReattributed ?? 0).toBe(0);
    expect(store.getSessionById(receipt.session.id)?.changedFiles).toEqual([]);
  });
});
