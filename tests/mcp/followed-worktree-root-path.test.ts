import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { git } from "../helpers/monorepo.js";

/**
 * A request from a followed worktree is answered with `project.rootPath` = the folder it named, so the Agent's next
 * write names the checkout it is in, not the registered one. Every operation that takes `projectRoot` and answers
 * with a root is a row here; a new one belongs in one of the two tables.
 */
const cleanups: Array<() => unknown> = [];
let store: WorkIntelligenceStore;
// Both as a stored root is spelled: `canonicalizeProjectRoot` lowercases a Windows path.
let registered: string;
let worktree: string;
let knowledgeId: string;
let sessionId: string;
let call: (operation: string, args: Record<string, unknown>) => Promise<string>;

beforeAll(async () => {
  const base = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-root-path-")));
  cleanups.push(() => rmSync(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }));
  mkdirSync(join(base, "orchard"));
  registered = canonicalizeProjectRoot(join(base, "orchard"));
  git(registered, "init", "-q", "-b", "main");
  writeFileSync(join(registered, "a.txt"), "a\n");
  git(registered, "add", ".");
  git(registered, "commit", "-q", "-m", "first");
  git(registered, "worktree", "add", "-q", "-b", "picker", join(base, "picker"));
  worktree = canonicalizeProjectRoot(join(base, "picker"));
  store = new WorkIntelligenceStore(join(base, "work.sqlite"), { backup: { directory: join(base, "backups") } });
  cleanups.push(() => store.close());
  const projectId = store.addProject("Orchard", registered).id;
  store.updateProject(projectId, { status: "tracked" });
  await store.setProjectFollowWorktrees(projectId, true);
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "root-path-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());

  // A tool outside the listed core is reached through the dispatcher of its kind.
  const direct = new Set((await client.listTools()).tools.map((tool) => tool.name));
  const writes = new Set(["work_finalize_session", "work_record_knowledge", "work_import_handoffs"]);
  call = async (operation, args) => {
    const viaDispatcher = !direct.has(operation);
    const dispatcher = writes.has(operation) ? "work_write_idempotent" : "work_read";
    const result = await client.callTool({
      name: viaDispatcher ? dispatcher : operation,
      arguments: viaDispatcher ? { operation, arguments: args } : args,
    });
    const [content] = result.content as Array<{ text: string }>;
    if (result.isError || !content!.text.startsWith("{")) throw new Error(content!.text);
    return content!.text;
  };

  const finalized = JSON.parse(
    await call("work_finalize_session", {
      projectRoot: worktree,
      idempotencyKey: "root-path",
      title: "Fictional work",
      summary: "Fictional summary.",
      changedFiles: ["a.txt"],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Fictional step"] },
    }),
  ) as { session: { id: string } };
  sessionId = finalized.session.id;
  const recorded = JSON.parse(
    await call("work_record_knowledge", {
      projectRoot: worktree,
      idempotencyKey: "root-path-knowledge",
      kind: "gotcha",
      title: "Fictional gotcha",
      body: "Fictional body.",
    }),
  ) as { knowledge: { id: string; projectId: string } };
  knowledgeId = recorded.knowledge.id;
}, 60_000);

afterAll(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const rootPaths = (answer: string): string[] =>
  [...answer.matchAll(/"rootPath":("(?:[^"\\]|\\.)*")/g)].map((match) => JSON.parse(match[1]!) as string);

const graphEnds = (): { from: string; to: string } => {
  const projectId = store.listProjects()[0]!.id;
  return { from: `project:${projectId}`, to: `session:${sessionId}` };
};

describe("project.rootPath in an answer to a followed worktree", () => {
  it.each<[string, () => Record<string, unknown>]>([
    ["work_get_project_status", () => ({})],
    ["work_get_context", () => ({})],
    ["work_get_context", () => ({ task: "Fictional" })],
    ["work_search_knowledge", () => ({})],
    ["work_search_knowledge", () => ({ view: "compact", q: "Fictional" })],
    ["work_get_knowledge_history", () => ({ knowledgeId })],
    ["work_get_graph", () => ({})],
    ["work_get_graph_path", () => graphEnds()],
    ["work_get_graph_path", () => ({ ...graphEnds(), includeDerived: true })],
    ["work_preview_handoff_import", () => ({})],
  ])("%s is that folder", async (operation, args) => {
    const roots = rootPaths(await call(operation, { projectRoot: worktree, ...args() }));
    expect(roots.length).toBeGreaterThan(0);
    expect(new Set(roots)).toEqual(new Set([worktree]));
  });

  it.each<[string, Record<string, unknown>]>([
    ["work_recall", { q: "Fictional" }],
    ["work_search", { q: "Fictional" }],
    ["work_list_sessions", {}],
    ["work_list_outstanding_items", {}],
    ["work_list_outstanding_cleanup_requests", {}],
    ["work_get_file_history", { paths: ["a.txt"] }],
    ["work_preview_metadata_backfill", {}],
    ["work_import_handoffs", { sourcePaths: [] }],
  ])("%s answers with no root", async (operation, args) => {
    expect(rootPaths(await call(operation, { projectRoot: worktree, ...args }))).toEqual([]);
  });

  // The MCP answer of the preview leaves the root out; the storage result is what another reader of it gets.
  it("is that folder in the backfill preview the store returns", () => {
    expect(store.previewMetadataBackfill({ projectRoot: worktree })).toMatchObject({ project: { rootPath: worktree } });
  });

  // The MCP answer of the import is a receipt with no project; the storage result, which REST answers with, has one.
  it("is that folder in the handoff import result the store returns", () => {
    expect(store.importHandoffs({ projectRoot: worktree, sourcePaths: [] })).toMatchObject({
      project: { rootPath: worktree },
    });
  });

  it("stays the registered root for a request from the registered root", async () => {
    for (const operation of ["work_get_project_status", "work_get_context", "work_get_graph"]) {
      expect(new Set(rootPaths(await call(operation, { projectRoot: registered })))).toEqual(new Set([registered]));
    }
  });
});
