// adv-675 part 7 (M-7 M2): what an MCP answer says of a replay.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, expect, it } from "vitest";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const { createWorkIntelligenceMcpServer } = await import("../../apps/mcp/src/server.js");
const { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } = await import("../../packages/storage/src/index.js");

type Any = Record<string, any>;
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connected() {
  const directory = makeTemporaryDirectory("adv675-p7-");
  const root = join(directory, "project");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(
    () => rmSync(directory, { recursive: true, force: true }),
    () => store.close(),
  );
  const project = store.addProject("Apps", root);
  store.updateProject(project.id, { status: "tracked" });
  const made = store.finalizeSession({
    projectRoot: root,
    idempotencyKey: "apps",
    title: "Apps",
    summary: "Apps summary.",
    workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/a.ts"],
    verification: { status: "passed" },
  } as never) as Any;
  const sessionId = made.session.id as string;
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  const replace = async (idempotencyKey: string, summary: string) => {
    const result = await client.callTool({
      name: "work_write_overwrite",
      arguments: {
        operation: "work_update_session_summary",
        arguments: { sessionId, idempotencyKey, mode: "replace", summary },
      },
    });
    const [content] = result.content as Array<{ text: string }>;
    return { isError: result.isError ?? false, body: JSON.parse(content!.text) as Any };
  };
  return { store, sessionId, replace };
}

it("a replay receipt does not echo the summary a later write stored [M2]", async () => {
  const s = await connected();
  const first = await s.replace("m2-1", "First text.");
  expect(first).toMatchObject({ isError: false, body: { outcome: "summary_updated" } });
  expect(first.body.masked).toBeUndefined();
  await s.replace("m2-2", "Second text.");
  const replay = await s.replace("m2-1", "First text.");
  expect(replay.body.duplicate).toBe(true);
  // The summary now is the second text; the replayed request neither wrote it nor was changed into it.
  expect(replay.body.masked).toBeUndefined();
  expect(JSON.stringify(replay.body)).not.toContain("Second text.");
});

// rt-675e M-1: a receipt without `masked` has one meaning, on a first answer and on a replay: the text sent is what
// the operation stored of it. Masking is a function of the request, so a replay computes it again; nothing is stored
// for it.
it("a replay says of its request what the first answer said, whatever the field holds now [M-1]", async () => {
  const s = await connected();
  const secret = ["sk", "a1B2c3D4e5".repeat(3)].join("-");
  const first = await s.replace("m1-1", `Rotated ${secret} today.`);
  expect(first.body.masked).toBe(true);
  expect(s.store.getSessionById(s.sessionId)?.summary).toBe("Rotated [REDACTED:openai_token] today.");
  const again = await s.replace("m1-1", `Rotated ${secret} today.`);
  expect(again.body).toMatchObject({ duplicate: true, masked: true, redactions: first.body.redactions });
  await s.replace("m1-2", "A later text.");
  const late = await s.replace("m1-1", `Rotated ${secret} today.`);
  expect(late.body).toMatchObject({ duplicate: true, masked: true, redactions: first.body.redactions });
  expect(JSON.stringify(late.body)).not.toContain("A later text.");
  // A request stored as sent has no `masked` in either answer.
  const plain = await s.replace("m1-3", "Plain text.");
  const plainAgain = await s.replace("m1-3", "Plain text.");
  expect([plain.body.masked, plainAgain.body.masked]).toEqual([undefined, undefined]);
});
