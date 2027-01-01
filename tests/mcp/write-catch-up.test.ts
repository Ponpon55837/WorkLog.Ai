/*
 *   a write that needs the projections catches up before its snapshot, and outside any transaction
 *
 * Another process saves a Session with 100 files; the Agent's next call answers from it, the first time it is sent.
 */
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { fillDisk } from "../helpers/unwritable.js";
import { asRead } from "../helpers/submit-as-read.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Answer = Record<string, unknown> & { outcome: string };

async function world() {
  const base = makeTemporaryDirectory("work-intelligence-write-catch-up-");
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  const root = join(base, "orchard");
  mkdirSync(root);
  const open = () => {
    const store = new WorkIntelligenceStore(join(base, "work.sqlite"), {
      backup: { directory: join(base, "backups") },
    });
    cleanups.push(() => store.close());
    return store;
  };
  const store = open();
  buildProjections(store);
  const other = open();
  store.updateProject(store.addProject("Orchard", root).id, { status: "tracked" });

  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "write-catch-up-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  const call = async (dispatcher: string, operation: string, args: Record<string, unknown>): Promise<Answer> => {
    const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
    const [content] = result.content as Array<{ text: string }>;
    if (result.isError) throw new Error(content!.text);
    return JSON.parse(content!.text) as Answer;
  };

  const save = (by: WorkIntelligenceStore, key: string, changedFiles: string[]) => {
    const saved = by.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: "Synthetic work.",
      changedFiles,
      verification: { status: "passed" },
    });
    if (saved.outcome !== "finalized") throw new Error(saved.outcome);
  };
  const record = (key: string) => {
    const recorded = store.recordKnowledge(
      {
        projectRoot: root,
        idempotencyKey: key,
        kind: "gotcha",
        title: `Orchard ${key}`,
        body: `The ${key} stay closed.`,
        appliesTo: [`src/${key}/**`],
      },
      "agent",
    );
    if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
    return recorded.knowledge.id;
  };
  /** What another process saves: 100 files at once, which its own save leaves to the readers to index. */
  const saveElsewhere = (folder: string) =>
    save(
      other,
      `elsewhere-${folder}`,
      Array.from({ length: 100 }, (_, index) => `src/${folder}/${index}.ts`),
    );
  const request = (key: string) =>
    call("work_write_idempotent", "work_request_agent_review", { projectRoot: root, idempotencyKey: key });
  return { store, root, call, save, record, saveElsewhere, request };
}

describe("a write through MCP after another process saved 100 files", () => {
  it("takes an Agent review verdict the first time it is sent", async () => {
    const { store, root, call, save, record, saveElsewhere } = await world();
    const itemId = record("gates");
    save(store, "touch", ["src/gates/latch.ts"]);
    const opened = store.requestAgentReview({ projectRoot: root, idempotencyKey: "review-1" });
    if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
    saveElsewhere("sheds");

    const answer = await call("work_write_overwrite", "work_submit_agent_review_verdicts", {
      ...asRead(store, {
        requestId: opened.request.id,
        idempotencyKey: "submit-1",
        verdicts: [{ itemKind: "knowledge", itemId, verdict: "confirm", reason: "The latch still holds." }],
      }),
    });
    expect(answer).toMatchObject({ outcome: "agent_review_verdicts_submitted", results: { applied: [0] } });
  });

  it("says that the disk is full, and answers the verdict it stored once there is room", async () => {
    const { store, root, call, save, record, saveElsewhere } = await world();
    const itemId = record("gates");
    save(store, "touch", ["src/gates/latch.ts"]);
    const opened = store.requestAgentReview({ projectRoot: root, idempotencyKey: "review-1" });
    if (opened.outcome !== "agent_review_request") throw new Error(opened.outcome);
    saveElsewhere("sheds");
    const submit = () =>
      call("work_write_overwrite", "work_submit_agent_review_verdicts", {
        ...asRead(store, {
          requestId: opened.request.id,
          idempotencyKey: "submit-1",
          verdicts: [{ itemKind: "knowledge", itemId, verdict: "confirm", reason: "The latch still holds." }],
        }),
      });

    const free = fillDisk(store.databaseHandle);
    await expect(submit()).rejects.toThrow("DATABASE_DISK_FULL");
    free();
    expect(await submit()).toMatchObject({ results: { applied: [0] } });
    saveElsewhere("barns");
    fillDisk(store.databaseHandle);
    expect(await submit()).toMatchObject({ duplicate: true });
  });

  it("opens the review request of Knowledge in doubt", async () => {
    const { store, save, record, saveElsewhere, request } = await world();
    record("gates");
    save(store, "touch", ["src/gates/latch.ts"]);
    saveElsewhere("sheds");

    const answer = await request("review-1");
    expect(answer).toMatchObject({ outcome: "agent_review_request" });
    expect(answer).not.toHaveProperty("unchecked");
  });
});
