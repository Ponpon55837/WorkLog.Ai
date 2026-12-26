import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { builtBeforeReads } from "../helpers/build-projections.js";

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connect() {
  const root = mkdtempSync(join(tmpdir(), "work-intelligence-mcp-read-audit-"));
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  const project = store.addProject("Read audit fixture", root);
  store.updateProject(project.id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "fiction-audit-agent", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  return { client, store, root };
}

function auditRows(store: WorkIntelligenceStore): Array<Record<string, unknown>> {
  return (store as unknown as { db: { prepare(sql: string): { all(): Array<Record<string, unknown>> } } }).db
    .prepare("SELECT * FROM agent_read_audit ORDER BY created_at, rowid")
    .all();
}

function latestSessionId(store: WorkIntelligenceStore): unknown {
  return (store as unknown as { db: { prepare(sql: string): { get(): Record<string, unknown> } } }).db
    .prepare("SELECT id FROM sessions ORDER BY rowid DESC LIMIT 1")
    .get().id;
}

async function call(client: Client, dispatcher: string, operation: string, args: Record<string, unknown>) {
  return client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
}

describe("MCP passive read audit", () => {
  it("records one row per successful read with the client name, and none for writes", async () => {
    const { client, store, root } = await connect();
    const finalize = await call(client, "work_write_idempotent", "work_finalize_session", {
      projectRoot: root,
      idempotencyKey: "audit-mcp-1",
      title: "Synthetic audit lantern",
      summary: "Synthetic audit lantern summary.",
      workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    });
    expect(finalize.isError).toBeFalsy();
    expect(auditRows(store)).toEqual([]);

    const recall = await call(client, "work_read", "work_recall", { projectRoot: root, q: "lantern" });
    expect(recall.isError).toBeFalsy();
    const rows = auditRows(store);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ tool: "work_recall", agent_client: "fiction-audit-agent", outcome: "recall" });
    expect(Number(rows[0]!.returned_count)).toBeGreaterThan(0);
    expect(JSON.stringify(rows[0])).not.toContain("lantern");
  });

  it("records the character count of the response actually sent, text plus structuredContent", async () => {
    const { client, store, root } = await connect();
    await call(client, "work_write_idempotent", "work_finalize_session", {
      projectRoot: root,
      idempotencyKey: "audit-mcp-chars",
      title: "Synthetic chars lantern",
      summary: "Synthetic chars lantern summary with a non-ASCII word: 燈籠.",
      workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    });
    const sessionId = String(latestSessionId(store));
    const sentChars = (response: Awaited<ReturnType<typeof call>>): number =>
      (response.content as Array<{ type: string; text: string }>)
        .filter((item) => item.type === "text")
        .reduce((sum, item) => sum + item.text.length, 0) +
      (response.structuredContent === undefined ? 0 : JSON.stringify(response.structuredContent).length);

    const recall = await call(client, "work_read", "work_recall", { projectRoot: root, q: "lantern" });
    const detail = await call(client, "work_read", "work_get_session", { sessionId });
    expect(recall.structuredContent).toBeUndefined();
    expect(detail.structuredContent).toBeDefined();

    const rows = auditRows(store);
    expect(rows.map((row) => row.response_chars)).toEqual([sentChars(recall), sentChars(detail)]);
    expect(Number(rows[0]!.response_chars)).toBeGreaterThan(0);
    expect(JSON.stringify(rows)).not.toContain("燈籠");
  });

  it("counts an invalid-input read's error response and never audits a write's size", async () => {
    const { client, store } = await connect();
    const invalid = await call(client, "work_read", "work_recall", { q: 5 });
    expect(invalid.isError).toBe(true);
    const rows = auditRows(store);
    expect(rows.map((row) => [row.error_code, row.response_chars])).toEqual([
      ["invalid_input", (invalid.content as Array<{ text: string }>)[0]!.text.length],
    ]);
  });

  it("audits an unchanged Session re-read as session_unchanged with its id", async () => {
    const { client, store, root } = await connect();
    await call(client, "work_write_idempotent", "work_finalize_session", {
      projectRoot: root,
      idempotencyKey: "audit-mcp-unchanged",
      title: "Synthetic unchanged lantern",
      summary: "Synthetic unchanged summary.",
      workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    });
    const sessionId = String(latestSessionId(store));
    const full = await call(client, "work_read", "work_get_session", { sessionId });
    const body = JSON.parse((full.content as Array<{ text: string }>)[0]!.text) as { session: { revision: string } };
    const unchanged = await call(client, "work_read", "work_get_session", {
      sessionId,
      knownRevision: body.session.revision,
    });
    expect(unchanged.isError).toBeFalsy();
    expect(JSON.parse((unchanged.content as Array<{ text: string }>)[0]!.text)).toMatchObject({
      outcome: "session_unchanged",
      session: { id: sessionId, revision: body.session.revision },
    });
    expect(unchanged.structuredContent).toEqual({
      ...JSON.parse((unchanged.content as Array<{ text: string }>)[0]!.text),
      sessionId,
      revision: body.session.revision,
    });
    const rows = auditRows(store);
    expect(rows.map((row) => [row.tool, row.outcome, row.session_ids_json, row.returned_count])).toEqual([
      ["work_get_session", "session_detail", JSON.stringify([sessionId]), 1],
      ["work_get_session", "session_unchanged", JSON.stringify([sessionId]), 1],
    ]);
  });

  it("does not fail the read when the audit insert fails", async () => {
    const { client, store, root } = await connect();
    (store as unknown as { db: { exec(sql: string): void } }).db.exec("DROP TABLE agent_read_audit");
    const result = await call(client, "work_read", "work_get_context", { projectRoot: root });
    expect(result.isError).toBeFalsy();
  });

  it("records the read duration in whole milliseconds", async () => {
    const { client, store, root } = await connect();
    const result = await call(client, "work_read", "work_get_project_status", { projectRoot: root });
    expect(result.isError).toBeFalsy();
    const [row] = auditRows(store);
    expect(row).toMatchObject({ tool: "work_get_project_status", error_code: null });
    expect(Number.isInteger(row!.duration_ms)).toBe(true);
    expect(Number(row!.duration_ms)).toBeGreaterThanOrEqual(0);
  });

  it("records failed reads by code only and keeps each response unchanged", async () => {
    const { client, store, root } = await connect();
    const invalid = await call(client, "work_read", "work_recall", { projectRoot: root, unknownSecretKey: "x" });
    expect(invalid.isError).toBe(true);

    const busy = Object.assign(new Error("database is locked: secret detail"), { code: "SQLITE_BUSY" });
    const recall = vi.spyOn(store, "recall").mockImplementationOnce(() => {
      throw busy;
    });
    const busyResult = await call(client, "work_read", "work_recall", { projectRoot: root, q: "lantern" });
    expect(busyResult.isError).toBe(true);
    expect(JSON.stringify(busyResult.content)).toContain("DATABASE_BUSY");

    recall.mockImplementationOnce(() => {
      throw Object.assign(new Error("restart"), { code: "MCP_RESTART_REQUIRED" });
    });
    const restart = await call(client, "work_read", "work_recall", { projectRoot: root, q: "lantern" });
    expect(JSON.stringify(restart.content)).toContain("MCP_RESTART_REQUIRED");

    recall.mockImplementationOnce(() => {
      throw new Error("unexpected secret failure");
    });
    const failed = await call(client, "work_read", "work_recall", { projectRoot: root, q: "lantern" });
    expect(failed.isError).toBe(true);

    const rows = auditRows(store);
    expect(rows.map((row) => [row.tool, row.outcome, row.error_code, row.returned_count])).toEqual([
      ["work_recall", "error", "invalid_input", 0],
      ["work_recall", "error", "database_busy", 0],
      ["work_recall", "error", "restart_required", 0],
      ["work_recall", "error", "internal_error", 0],
    ]);
    expect(rows[0]!.duration_ms).toBeNull();
    for (const row of rows.slice(1)) expect(Number.isInteger(row.duration_ms)).toBe(true);
    expect(JSON.stringify(rows)).not.toMatch(/secret|lantern/);
  });

  it("reads the history of the longest path a save takes, and refuses a longer one on both sides (#592)", async () => {
    const { client, root } = await connect();
    const save = (path: string) =>
      call(client, "work_write_idempotent", "work_finalize_session", {
        projectRoot: root,
        idempotencyKey: `longest-path-${path.length}`,
        title: "Synthetic long path",
        summary: "Synthetic long path summary.",
        workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [path],
        verification: { status: "passed" },
      });
    const read = (path: string, match: string) =>
      call(client, "work_read", "work_get_file_history", { projectRoot: root, paths: [path], match });
    const longest = `${"folder/".repeat(142)}lamp.ts`.slice(-1_000);
    expect(longest).toHaveLength(1_000);
    expect((await save(longest)).isError).toBeFalsy();
    for (const match of ["key", "exact"]) {
      const found = await read(longest, match);
      expect(found.isError, match).toBeFalsy();
      expect(JSON.stringify(found), match).toContain("Synthetic long path");
    }
    for (const refused of [
      await save(`x${longest}`),
      await read(`x${longest}`, "key"),
      await read(`x${longest}`, "exact"),
    ]) {
      expect(refused.isError).toBe(true);
      expect(JSON.stringify(refused)).toContain("1000");
    }
  });

  it("audits a file history read with the Sessions and Knowledge it returned, and rejects unsafe paths", async () => {
    const { client, store, root } = await connect();
    await call(client, "work_write_idempotent", "work_finalize_session", {
      projectRoot: root,
      idempotencyKey: "audit-history-1",
      title: "Synthetic audit beacon",
      summary: "Synthetic audit beacon summary.",
      workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: ["src/beacon.ts"],
      verification: { status: "failed" },
    });
    const knowledge = await call(client, "work_write_idempotent", "work_record_knowledge", {
      projectRoot: root,
      idempotencyKey: "audit-history-knowledge",
      kind: "gotcha",
      title: "Synthetic beacon gotcha",
      body: "Fictional note.",
      appliesTo: ["src/*.ts"],
    });
    expect(knowledge.isError).not.toBe(true);
    const result = await call(client, "work_read", "work_get_file_history", {
      projectRoot: root,
      paths: ["src/beacon.ts"],
    });
    expect(result.isError).not.toBe(true);

    for (const paths of [
      ["../outside.ts"],
      ["src/../../outside.ts"],
      ["/etc/hosts"],
      ["C:\\temp\\a.ts"],
      ["~/a.ts"],
      [],
    ]) {
      const rejected = await call(client, "work_read", "work_get_file_history", { projectRoot: root, paths });
      expect(rejected.isError, JSON.stringify(paths)).toBe(true);
    }
    const extraKey = await call(client, "work_read", "work_get_file_history", {
      projectRoot: root,
      paths: ["src/beacon.ts"],
      includeWorktree: true,
    });
    expect(extraKey.isError).toBe(true);
    const tooMany = await call(client, "work_read", "work_get_file_history", {
      projectRoot: root,
      paths: ["a.ts", "b.ts", "c.ts", "d.ts"],
    });
    expect(tooMany.isError).toBe(true);
    const cursorWithTwoPaths = await call(client, "work_read", "work_get_file_history", {
      projectRoot: root,
      paths: ["a.ts", "b.ts"],
      cursor: "AAAA",
    });
    expect(cursorWithTwoPaths.isError).toBe(true);
    const forgedCursor = await call(client, "work_read", "work_get_file_history", {
      projectRoot: root,
      paths: ["a.ts"],
      cursor: "not-a-cursor",
    });
    // A cursor of the right shape that no list wrote is a refused cursor, not invalid input.
    expect(forgedCursor.isError).not.toBe(true);
    expect(JSON.stringify(forgedCursor.content)).toContain("invalid_cursor");

    const reads = store.listAgentReads({}).items.filter((read) => read.tool === "work_get_file_history");
    const succeeded = reads.find((read) => read.outcome === "file_history")!;
    expect(succeeded.sessionIds).toEqual([latestSessionId(store)]);
    expect(succeeded.knowledgeIds).toHaveLength(1);
    expect(reads.filter((read) => read.errorCode === "invalid_input")).toHaveLength(9);
  });

  it("does not audit writes that fail", async () => {
    const { client, store } = await connect();
    const result = await call(client, "work_write_idempotent", "work_finalize_session", { projectRoot: "/nowhere" });
    expect(result.isError).toBe(true);
    expect(auditRows(store)).toEqual([]);
  });
});
