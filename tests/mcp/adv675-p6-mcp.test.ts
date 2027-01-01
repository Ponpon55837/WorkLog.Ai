// adv-675 part 6: the same rulings through the REST API and the MCP tools. Synthetic data only.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

type Any = Record<string, any>;
const PB = "[REDACTED:private_block]";
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

function seeded(status: "passed" | "in_progress" = "passed") {
  const directory = makeTemporaryDirectory("adv675-apps-");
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
    workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: ["Next"] },
    changedFiles: ["src/a.ts"],
    verification: { status },
  } as never) as Any;
  const sessionId = made.session.id as string;
  const read = () => store.getSessionById(sessionId) as Any;
  return { store, root, sessionId, read };
}

describe("MCP", () => {
  async function connect(store: WorkIntelligenceStore) {
    const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    cleanups.push(() => client.close());
    return async (tool: string, operation: string, args: Any) => {
      const result = await client.callTool({ name: tool, arguments: { operation, arguments: args } });
      const [content] = result.content as Array<{ text: string }>;
      return { isError: result.isError, body: JSON.parse(content!.text) as Any };
    };
  }

  it("a replace hides only the block chosen, against the revision the receipt gave; in-place finalize takes a selection", async () => {
    const s = seeded("in_progress");
    const call = await connect(s.store);
    const text = "Agent <private>a</private> and <private>b</private>";
    const bare = await call("work_write_overwrite", "work_update_session_summary", {
      sessionId: s.sessionId,
      idempotencyKey: "mcp-1",
      mode: "replace",
      summary: text,
    });
    // Rule b: a field that would store a tag as text names its version; the refusal carries none, so the caller reads.
    expect(bare.body).toMatchObject({ outcome: "private_selection_rejected", reason: "version_required" });
    expect(bare.body).not.toHaveProperty("currentVersion");
    expect(s.read().summary).not.toBe(text);
    const revision = s.read().writeRevision;
    const none = await call("work_write_overwrite", "work_update_session_summary", {
      sessionId: s.sessionId,
      idempotencyKey: "mcp-0",
      mode: "replace",
      summary: text,
      privateSelection: { baseVersion: revision, blocks: [] },
    });
    expect(none.isError ?? false, JSON.stringify(none.body)).toBe(false);
    expect(s.read().summary).toBe(text);
    expect(none.body.session.writeRevision).toBe(s.read().writeRevision);
    const first = { start: text.indexOf("<private>"), end: text.indexOf("</private>") + 10 };
    const picked = await call("work_write_overwrite", "work_update_session_summary", {
      sessionId: s.sessionId,
      idempotencyKey: "mcp-2",
      mode: "replace",
      summary: text,
      privateSelection: { baseVersion: s.read().writeRevision, blocks: [first] },
    });
    expect(picked.isError ?? false, JSON.stringify(picked.body)).toBe(false);
    expect(s.read().summary).toBe(`Agent ${PB} and <private>b</private>`);
    const stale = await call("work_write_overwrite", "work_update_session_summary", {
      sessionId: s.sessionId,
      idempotencyKey: "mcp-3",
      mode: "replace",
      summary: text,
      privateSelection: { baseVersion: revision, blocks: [first] },
    });
    expect(stale.body.outcome).toBe("private_selection_rejected");
    expect(stale.body.currentVersion).toBe(s.read().writeRevision);

    const done = "Done <private>d</private>";
    const finalized = await call("work_write_idempotent", "work_finalize_session", {
      projectRoot: s.root,
      idempotencyKey: "apps",
      title: "Apps",
      summary: done,
      verification: { status: "passed" },
      changedFiles: ["src/a.ts"],
      workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
      privateSelection: {
        baseVersion: s.read().writeRevision,
        blocks: [{ field: "summary", start: 5, end: done.length }],
      },
    });
    expect(finalized.isError ?? false, JSON.stringify(finalized.body)).toBe(false);
    expect(s.read().summary).toBe(`Done ${PB}`);
    expect(s.read().verification.status).toBe("passed");
  });
});
