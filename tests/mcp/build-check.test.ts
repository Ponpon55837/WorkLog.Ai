// How the build on disk is checked before each operation (`McpBuildCheck`): a write waits for every runtime file, a read
// looks at the marks of a build alone. Every operation the server registers is asked, so one that takes the other fails.
import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import type { McpBuildCheck } from "../../packages/shared/src/mcp-runtime.js";
import {
  connect,
  KNOWLEDGE_WRITES,
  REGISTERED_READS,
  REGISTERED_WRITES,
  REQUEST_WRITES,
  send,
  SESSION_WRITES,
} from "../helpers/mcp-write-entries.js";
import { WriteWorlds, type WriteEntry, type WriteWorld } from "../helpers/write-world.js";

const WRITES: Readonly<Record<string, WriteEntry>> = { ...SESSION_WRITES, ...KNOWLEDGE_WRITES, ...REQUEST_WRITES };

const inProject = ({ root }: WriteWorld) => ({ projectRoot: root });
const week = { period: "week" };

const READS: Readonly<Record<string, (w: WriteWorld) => object>> = {
  work_get_project_status: inProject,
  work_get_session: ({ ids }) => ({ sessionId: ids.first }),
  work_list_outstanding_cleanup_requests: inProject,
  work_get_outstanding_cleanup_context: ({ ids }) => ({ requestId: ids.cleanup }),
  work_list_sessions: inProject,
  work_list_decisions: inProject,
  work_list_outstanding_items: inProject,
  work_recall: ({ root }) => ({ projectRoot: root, query: "gate" }),
  work_search: ({ root }) => ({ projectRoot: root, q: "gate" }),
  work_get_context: inProject,
  work_get_file_history: ({ root }) => ({ projectRoot: root, paths: ["src/a.ts"] }),
  work_search_knowledge: inProject,
  work_get_knowledge_history: ({ ids }) => ({ knowledgeId: ids.rule }),
  work_get_knowledge_page_context: ({ root }) => ({ projectRoot: root, slug: "architecture" }),
  work_get_graph: inProject,
  work_get_graph_path: ({ root, ids }) => ({
    projectRoot: root,
    from: `session:${ids.first}`,
    to: `session:${ids.second}`,
  }),
  work_get_report: () => week,
  work_export_report: () => week,
  work_list_report_synthesis_requests: inProject,
  work_preview_metadata_backfill: inProject,
  work_list_metadata_backfill_requests: inProject,
  work_preview_handoff_import: inProject,
};

let worlds: WriteWorlds;
let client: Client | undefined;

beforeAll(() => {
  worlds = new WriteWorlds();
});
afterEach(async () => {
  await client?.close();
  client = undefined;
});
afterAll(() => {
  worlds.close();
});

/** What `name` answers a build that must be reconnected to, and the checks it asked for. */
async function asked(w: WriteWorld, name: string, input: object) {
  const checks: McpBuildCheck[] = [];
  client = await connect(w.store, (check) => {
    checks.push(check);
    return { restartRequired: true, monitoringAvailable: true };
  });
  return { checks, answer: await send(client, name, input) };
}

describe("the check of the build on disk", () => {
  it("is tried with every operation the server registers", () => {
    expect(Object.keys(READS).sort()).toEqual(REGISTERED_READS);
    expect(REGISTERED_READS.length + REGISTERED_WRITES.length).toBeGreaterThan(40);
  });

  it.each(Object.keys(WRITES))("%s waits for the full one, once, and writes nothing", async (name) => {
    const w = worlds.open(WRITES[name]!);
    const { checks, answer } = await asked(w, name, WRITES[name]!.input(w));
    expect(checks).toEqual(["full"]);
    expect(answer).toMatchObject({ failed: true, body: { code: "MCP_RESTART_REQUIRED" } });
  });

  it.each(Object.keys(READS))("%s looks at the marks, once, and is not refused", async (name) => {
    const w = worlds.open({ input: READS[name]! });
    const { checks, answer } = await asked(w, name, READS[name]!(w));
    expect(checks).toEqual(["marks"]);
    expect(answer.body).not.toMatchObject({ code: "MCP_RESTART_REQUIRED" });
  });
});
