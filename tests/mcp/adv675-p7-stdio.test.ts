// adv-675 part 7 (H-1, ruling D-F): the Agent's whole path, over a real stdio MCP connection. Every version used here
// is one a tool answered with; the test never reads the store to get one. Synthetic data only.
import { rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { afterEach, describe, expect, it } from "vitest";
import { WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { BarrierSandbox } from "../helpers/old-writer-barrier.js";

type Any = Record<string, any>;
const PB = "[REDACTED:private_block]";
const WORK = { outcomes: ["o"], scope: ["s"], decisions: [], verification: [], nextSteps: [] };
const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connected() {
  const sandbox = new BarrierSandbox();
  cleanups.push(() => rmSync(sandbox.root, { recursive: true, force: true }));
  const store = new WorkIntelligenceStore(sandbox.databasePath);
  const project = store.addProject("Stdio", sandbox.projectRoot);
  store.updateProject(project.id, { status: "tracked" });
  store.close();
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [
      "--import",
      sandbox.loaderUrl,
      fileURLToPath(new URL("../helpers/old-writer-barrier-mcp-entry.ts", import.meta.url)),
    ],
    env: sandbox.environment() as Record<string, string>,
    stderr: "ignore",
  });
  const client = new Client({ name: "adv675-stdio", version: "1.0.0" });
  await client.connect(transport);
  cleanups.push(() => client.close());
  const call = async (tool: string, operation: string, args: Any) => {
    const result = await client.callTool({ name: tool, arguments: { operation, arguments: args } });
    const [content] = result.content as Array<{ text: string }>;
    return { isError: result.isError === true, body: JSON.parse(content!.text) as Any };
  };
  const finalize = (key: string, extra: Any) =>
    call("work_write_idempotent", "work_finalize_session", {
      projectRoot: sandbox.projectRoot,
      idempotencyKey: key,
      title: "T",
      summary: "Started.",
      changedFiles: [],
      workSummary: WORK,
      verification: { status: "in_progress" },
      ...extra,
    });
  const read = (sessionId: string, extra: Any = {}) => call("work_read", "work_get_session", { sessionId, ...extra });
  return { client, call, finalize, read };
}
const block = (text: string, field: string, nth = 0) => {
  let start = -1;
  for (let i = 0; i <= nth; i += 1) start = text.indexOf("<private>", start + 1);
  return { field, start, end: text.indexOf("</private>", start) + "</private>".length };
};

describe("the version a selection is made against reaches the Agent", () => {
  it(
    "start receipt, then in-place finalize with a selection: the chosen block is hidden, a carried one stays text with a warning",
    { timeout: 120_000 },
    async () => {
      const { finalize, read } = await connected();
      const start = await finalize("k1", {});
      expect(start.isError, JSON.stringify(start.body)).toBe(false);
      const version = start.body.session.writeRevision as string;
      expect(version).toMatch(/^[^.]+\.\d+$/);
      const sessionId = start.body.session.id as string;

      // Every read an Agent may base a write on carries the same version, whatever it projects.
      const full = await read(sessionId);
      const revision = full.body.session.revision as string;
      for (const extra of [
        {},
        { view: "handoff" },
        { view: "completion" },
        { select: ["session.summary"] },
        { knownRevision: revision },
      ]) {
        const got = await read(sessionId, extra);
        expect(got.body.session.writeRevision, JSON.stringify(extra)).toBe(version);
      }
      // The version does not enter the content hash: `revision` still answers "did what I read change".
      expect((await read(sessionId, { knownRevision: revision })).body.outcome).toBe("session_unchanged");

      const summary = "Done <private>hunter2-secret</private>. Kept <private>literal</private>.";
      const done = await finalize("k1", {
        summary,
        verification: { status: "passed" },
        privateSelection: { baseVersion: version, blocks: [block(summary, "summary", 0)] },
      });
      expect(done.isError, JSON.stringify(done.body)).toBe(false);
      expect(done.body.outcome).toBe("finalized");
      expect(done.body.counts).toMatchObject({ privateTagsUnclosed: 1, privateTagsStray: 1 });
      // Absent would differ too: the receipt of a save that stored tags as text carries the next version.
      expect(done.body.session.writeRevision).toMatch(/^[0-9a-f]+\.\d+$/);
      expect(done.body.session.writeRevision).not.toBe(version);
      const stored = await read(sessionId, { select: ["session.summary", "session.verification"] });
      expect(stored.body.session.summary).toBe(`Done ${PB}. Kept <private>literal</private>.`);
      expect(stored.body.session.verification.status).toBe("passed");
      expect(stored.body.session.writeRevision).toBe(done.body.session.writeRevision);
    },
  );

  it(
    "a version that has passed refuses the whole finalize; read again, select again, send again with the same key",
    { timeout: 120_000 },
    async () => {
      const { call, finalize, read } = await connected();
      const start = await finalize("k2", {});
      const sessionId = start.body.session.id as string;
      const stale = start.body.session.writeRevision as string;
      const moved = await call("work_write_overwrite", "work_update_session_title", { sessionId, title: "Renamed" });
      expect(moved.isError, JSON.stringify(moved.body)).toBe(false);

      const summary = "Done <private>hunter2-secret</private>.";
      const request = (baseVersion: string) => ({
        title: "Renamed",
        summary,
        verification: { status: "passed" },
        privateSelection: { baseVersion, blocks: [block(summary, "summary")] },
      });
      const refused = await finalize("k2", request(stale));
      expect(refused.body).toMatchObject({ outcome: "private_selection_rejected", reason: "stale_version" });
      const after = await read(sessionId, { select: ["session.summary", "session.verification"] });
      expect(after.body.session.summary).toBe("Started.");
      expect(after.body.session.verification.status).toBe("in_progress");
      expect(after.body.session.writeRevision).toBe(refused.body.currentVersion);

      const again = await finalize("k2", request(after.body.session.writeRevision));
      expect(again.body.outcome, JSON.stringify(again.body)).toBe("finalized");
      expect((await read(sessionId, { select: ["session.summary"] })).body.session.summary).toBe(`Done ${PB}.`);
    },
  );

  it("the tool list tells the Agent how a selection counts", { timeout: 120_000 }, async () => {
    const { client } = await connected();
    const contract = await client.readResource({
      uri: "work-intelligence://agent/tool-contracts/work_finalize_session",
    });
    const text = (contract.contents as Array<{ text?: string }>)[0]?.text ?? "";
    expect(text).toContain("privateSelection");
    expect(text).toMatch(/UTF-16/);
    expect(text).toMatch(/writeRevision/);
  });

  it(
    "every operation that takes a selection states the three things an in-place write must know [H1d]",
    { timeout: 120_000 },
    async () => {
      const { client } = await connected();
      const index = await client.readResource({ uri: "work-intelligence://agent/tool-contracts" });
      const listed = (index.contents as Array<{ text?: string }>)[0]?.text ?? "";
      const operations = [...listed.matchAll(/^- (work_\w+)(?::|$)/gm)].map((match) => match[1]!);
      expect(operations.length).toBeGreaterThan(3);
      const taking: string[] = [];
      for (const operation of operations) {
        const contract = await client.readResource({ uri: `work-intelligence://agent/tool-contracts/${operation}` });
        const said = (contract.contents as Array<{ text?: string }>)[0]?.text ?? "";
        if (!said.includes('"privateSelection"')) continue;
        taking.push(operation);
        // Without a selection a block is stored as text; a refusal stores nothing; the retry keeps its key.
        expect(said, operation).toMatch(
          /hides a <private> block only if privateSelection names it against writeRevision/,
        );
        expect(said, operation).toMatch(/refused selection stores nothing/);
        expect(said, operation).toMatch(/read again, select again, resend with the same idempotencyKey/);
      }
      expect(taking.sort()).toEqual([
        "work_finalize_session",
        "work_update_session_summary",
        "work_update_session_work_summary",
      ]);
    },
  );
});
