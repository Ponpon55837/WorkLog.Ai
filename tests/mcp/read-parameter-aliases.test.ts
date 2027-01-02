import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const CONTRACT_URI = "work-intelligence://agent/tool-contracts";

/** Read operations that take no project scope, each with the reason. Every other one must take both forms. */
const NO_PROJECT_SCOPE: Readonly<Record<string, string>> = {
  work_get_project_status: "the path is what is asked about",
  work_get_session: "located by sessionId",
};

type Args = Record<string, unknown>;

interface Answer {
  isError: boolean;
  text: string;
  json: Record<string, unknown>;
}

const cleanups: Array<() => Promise<void> | void> = [];
let client: Client;
let reads: Map<string, Set<string>>;
let tracked: { root: string; id: string };
let paused: { root: string; id: string };
let knowledgeId: string;
let pausedKnowledgeId: string;
let baseArgs: Readonly<Record<string, (scope: { id: string }) => Args>>;

async function call(operation: string, args: Args, dispatcher = "work_read"): Promise<Answer> {
  const result = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
  const [content] = result.content as Array<{ text: string }>;
  const text = content?.text ?? "null";
  return { isError: result.isError === true, text, json: JSON.parse(text) as Record<string, unknown> };
}

/** What two reads of one unchanged database may differ in: the moment they were made. */
function stable(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(stable);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !["server", "clock", "generatedAt", "exportedAt", "content", "filename"].includes(key))
      .map(([key, entry]) => [key, stable(entry)]),
  );
}

async function record(root: string, key: string): Promise<{ sessionId: string; knowledgeId: string }> {
  const finalized = await call(
    "work_finalize_session",
    {
      projectRoot: root,
      idempotencyKey: key,
      title: `Alpha ${key}`,
      summary: `Alpha ${key} summary.`,
      workSummary: {
        outcomes: ["Alpha done."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["Alpha next."],
      },
      changedFiles: ["src/a.ts"],
      verification: { status: "passed" },
    },
    "work_write_idempotent",
  );
  const sessionId = (finalized.json.session as { id: string }).id;
  const knowledge = await call(
    "work_record_knowledge",
    {
      projectRoot: root,
      sessionId,
      idempotencyKey: `${key}-knowledge`,
      kind: "procedure",
      title: `Alpha procedure ${key}`,
      body: "Alpha body.",
    },
    "work_write_idempotent",
  );
  return { sessionId, knowledgeId: (knowledge.json.knowledge as { id: string }).id };
}

beforeAll(async () => {
  const store = new WorkIntelligenceStore(":memory:");
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => store.close(),
    () => client.close(),
  );

  const project = (name: string) => {
    const root = makeTemporaryDirectory("work-intelligence-alias-");
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    mkdirSync(join(root, ".openspec", "handoffs"), { recursive: true });
    writeFileSync(join(root, ".openspec", "handoffs", "one.md"), "# Handoff\n\nAlpha.\n");
    const added = store.addProject(name, root);
    store.updateProject(added.id, { status: "tracked" });
    return { root: added.rootPath, id: added.id };
  };
  tracked = project("Tracked");
  paused = project("Paused");

  const first = await record(tracked.root, "one");
  knowledgeId = first.knowledgeId;
  pausedKnowledgeId = (await record(paused.root, "two")).knowledgeId;
  await call("work_request_outstanding_cleanup", { projectRoot: tracked.root }, "work_write_idempotent");
  await call("work_request_outstanding_cleanup", { projectRoot: paused.root }, "work_write_idempotent");
  store.updateProject(paused.id, { status: "paused" });

  const index = (await client.readResource({ uri: CONTRACT_URI })).contents[0] as { text: string };
  const section = index.text.split("## work_read\n")[1]!.split("\n## ")[0]!;
  reads = new Map();
  for (const match of section.matchAll(/^- (work_\w+)/gm)) {
    const name = match[1]!;
    const contract = (await client.readResource({ uri: `${CONTRACT_URI}/${name}` })).contents[0] as { text: string };
    const schema = JSON.parse(/```json\n([\s\S]*?)\n```/.exec(contract.text)![1]!) as { properties?: object };
    reads.set(name, new Set(Object.keys(schema.properties ?? {})));
  }

  baseArgs = {
    work_recall: () => ({ q: "Alpha" }),
    work_search: () => ({ q: "Alpha" }),
    work_list_sessions: () => ({ q: "Alpha" }),
    work_search_knowledge: () => ({ q: "Alpha" }),
    work_get_file_history: () => ({ paths: ["src/a.ts"] }),
    work_get_knowledge_history: () => ({ knowledgeId }),
    work_get_knowledge_page_context: () => ({ slug: "alpha", query: "Alpha" }),
    work_get_graph_path: (scope) => ({ from: `file:${scope.id}:src/a.ts`, to: `session:${first.sessionId}` }),
  };
});

afterAll(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function takesProject(keys: ReadonlySet<string>): boolean {
  return keys.has("projectRoot") || keys.has("projectId");
}

describe("every read operation", () => {
  it("takes a project scope unless it is listed with a reason", () => {
    expect(reads.size).toBeGreaterThanOrEqual(21);
    const without = [...reads].filter(([, keys]) => !takesProject(keys)).map(([name]) => name);
    expect(without).toEqual(["work_get_session"]);
    for (const name of Object.keys(NO_PROJECT_SCOPE)) expect(reads.has(name), name).toBe(true);
  });

  it("answers projectRoot and projectId alike", async () => {
    const differing: string[] = [];
    for (const [name, keys] of reads) {
      if (name in NO_PROJECT_SCOPE || !takesProject(keys)) continue;
      const args = baseArgs[name]?.(tracked) ?? {};
      const byRoot = await call(name, { ...args, projectRoot: tracked.root });
      const byId = await call(name, { ...args, projectId: tracked.id });
      expect(byRoot.isError, `${name}: ${byRoot.text}`).toBe(false);
      expect(byRoot.json.outcome ?? byRoot.json.tracked, name).not.toBe("skipped");
      if (byId.isError || JSON.stringify(stable(byId.json)) !== JSON.stringify(stable(byRoot.json))) {
        differing.push(`${name}: ${byId.text.slice(0, 160)}`);
      }
    }
    expect(differing).toEqual([]);
  });

  it("refuses projectRoot together with projectId, naming both", async () => {
    const accepted: string[] = [];
    for (const [name, keys] of reads) {
      if (name in NO_PROJECT_SCOPE || !takesProject(keys)) continue;
      const args = baseArgs[name]?.(tracked) ?? {};
      const both = await call(name, { ...args, projectRoot: tracked.root, projectId: tracked.id });
      if (!both.isError || !both.text.includes("Provide projectRoot or projectId, not both.")) accepted.push(name);
    }
    expect(accepted).toEqual([]);
  });

  it("skips an untracked project in either form, with none of its data", async () => {
    const leaking: string[] = [];
    for (const [name, keys] of reads) {
      if (name in NO_PROJECT_SCOPE || !takesProject(keys)) continue;
      const args = baseArgs[name]?.(paused) ?? {};
      for (const scope of [{ projectRoot: paused.root }, { projectId: paused.id }]) {
        const answer = await call(name, { ...args, ...scope });
        if (answer.json.outcome !== "skipped" || answer.text.includes("Alpha")) {
          leaking.push(`${name} ${Object.keys(scope)[0]}: ${answer.text.slice(0, 160)}`);
        }
      }
    }
    expect(leaking).toEqual([]);
    const context = await call("work_get_context", { projectId: paused.id });
    expect(context.json).toMatchObject({ outcome: "skipped", tracked: false, projectStatus: "paused" });
    expect(context.text).not.toContain(paused.root);
  });

  it("answers q and query alike and refuses them together", async () => {
    const failing: string[] = [];
    const queried = [...reads].filter(([, keys]) => keys.has("q") || keys.has("query"));
    expect(queried.length).toBeGreaterThanOrEqual(5);
    for (const [name, keys] of queried) {
      const canonical = keys.has("q") ? "q" : "query";
      const alias = canonical === "q" ? "query" : "q";
      const { q: _q, query: _query, ...rest } = baseArgs[name]?.(tracked) ?? {};
      const scoped = { ...rest, projectRoot: tracked.root };
      const named = await call(name, { ...scoped, [canonical]: "Alpha" });
      const aliased = await call(name, { ...scoped, [alias]: "Alpha" });
      const both = await call(name, { ...scoped, q: "Alpha", query: "Alpha" });
      expect(named.isError, `${name}: ${named.text}`).toBe(false);
      if (aliased.isError || JSON.stringify(stable(aliased.json)) !== JSON.stringify(stable(named.json))) {
        failing.push(`${name} alias: ${aliased.text.slice(0, 160)}`);
      }
      if (!both.isError || !both.text.includes("Provide q or query, not both.")) failing.push(`${name} both`);
    }
    expect(failing).toEqual([]);
  });

  it("tells work_get_context's q and query to use task, briefly and without the key list", async () => {
    for (const key of ["q", "query"]) {
      const answer = await call("work_get_context", { projectRoot: tracked.root, [key]: "Alpha" });
      expect(answer.isError).toBe(true);
      expect(answer.text).toContain(`\`${key}\` is not a key here: use \`task\`.`);
      expect(answer.text).not.toContain("Accepted keys");
      expect(answer.text.length).toBeLessThanOrEqual(300);
    }
  });

  it("says the alias rule once in the operation index and advertises no alias", async () => {
    const index = (await client.readResource({ uri: CONTRACT_URI })).contents[0] as { text: string };
    expect(index.text.match(/projectRoot or projectId/g)).toHaveLength(1);
    expect(reads.get("work_search")!.has("projectId")).toBe(false);
    expect(reads.get("work_search")!.has("query")).toBe(false);
    expect(reads.get("work_get_report")!.has("projectRoot")).toBe(false);
  });
});

describe("work_get_knowledge_history without a project", () => {
  it("needs only the Knowledge id", async () => {
    const answer = await call("work_get_knowledge_history", { knowledgeId });
    expect(answer.json).toMatchObject({ outcome: "knowledge_history", knowledge: { id: knowledgeId } });
  });

  it("is not_found under another project", async () => {
    const answer = await call("work_get_knowledge_history", { knowledgeId: pausedKnowledgeId, projectId: tracked.id });
    expect(answer.json).toMatchObject({ outcome: "not_found", knowledgeId: pausedKnowledgeId });
  });

  it("is skipped for an untracked project's Knowledge, with no Knowledge field", async () => {
    const answer = await call("work_get_knowledge_history", { knowledgeId: pausedKnowledgeId });
    expect(answer.json).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
    expect(answer.text).not.toContain("Alpha");
    expect(answer.text).not.toContain(paused.root);
  });

  it("is not_found for an id that names nothing", async () => {
    const answer = await call("work_get_knowledge_history", { knowledgeId: "00000000-0000-4000-8000-000000000000" });
    expect(answer.json).toMatchObject({ outcome: "not_found" });
  });
});
