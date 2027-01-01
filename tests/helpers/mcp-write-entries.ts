/*
 * Every write operation the MCP server registers, against another process and against failing statements. The list is
 * the server's own: an operation with no entry here fails the first test.
 */
import { fileURLToPath } from "node:url";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import type { BarrierSandbox } from "./old-writer-barrier.js";
import {
  cancelOpen,
  diagramInput,
  nextPageOf,
  reportOf,
  type Answer,
  type Call,
  type WriteEntry,
  type WriteWorld,
} from "./write-world.js";

const SERVER_ENTRY = fileURLToPath(new URL("./old-writer-barrier-mcp-entry.ts", import.meta.url));

type BuildStatus = Parameters<typeof createWorkIntelligenceMcpServer>[4];

const cancelled: WriteEntry["given"] = (w) => cancelOpen(w.user, w.ids);

/** Projects, Sessions and what hangs on them. */
export const SESSION_WRITES: Readonly<Record<string, WriteEntry>> = {
  work_finalize_session: {
    supplements: ["related", "next"],
    input: ({ root }) => ({
      projectRoot: root,
      idempotencyKey: "new",
      title: "New",
      summary: "Synthetic work.",
      changedFiles: ["src/new.ts"],
      verification: { status: "passed" },
      workSummary: {
        outcomes: ["Done."],
        scope: [],
        decisions: [],
        verification: [],
        nextSteps: ["Look again"],
      },
    }),
  },
  work_update_session_metadata: {
    input: ({ ids }) => ({ sessionId: ids.first, changedFiles: ["src/other.ts"], verification: { status: "failed" } }),
  },
  work_update_session_summary: {
    input: ({ ids }) => ({ sessionId: ids.first, idempotencyKey: "u", summary: "Changed." }),
  },
  work_update_session_title: { input: ({ ids }) => ({ sessionId: ids.first, title: "Changed" }) },
  work_update_session_work_summary: {
    input: ({ ids }) => ({
      sessionId: ids.first,
      idempotencyKey: "u",
      mode: "patch",
      workSummary: { outcomes: ["Changed."] },
    }),
  },
  work_void_session: { input: ({ ids }) => ({ sessionId: ids.second, voided: true, reason: "Wrong." }) },
  work_link_sessions: {
    input: ({ ids }) => ({ sessionId: ids.first, relatedSessionId: ids.second, relation: "related", linked: true }),
  },
  work_void_evidence: { input: ({ ids }) => ({ evidenceId: ids.evidence, voided: true, reason: "Wrong." }) },
  work_attach_evidence: {
    input: ({ ids }) => ({ sessionId: ids.first, kind: "log", reference: "logs/b.txt", summary: "More." }),
  },
  work_attach_diagram: {
    input: ({ ids }) => ({ sessionId: ids.first, idempotencyKey: "d2", ...diagramInput("Another") }),
  },
  work_import_handoffs: {
    input: ({ root }) => ({ projectRoot: root, sourcePaths: [".openspec/handoffs/one.md"] }),
  },
};

/** Knowledge, its candidates and pages, and decisions. */
export const KNOWLEDGE_WRITES: Readonly<Record<string, WriteEntry>> = {
  work_record_knowledge: {
    input: ({ root }) => ({
      projectRoot: root,
      idempotencyKey: "k",
      kind: "gotcha",
      title: "Gate",
      body: "Shut.",
      appliesTo: ["src/**"],
    }),
    supplements: ["appliesToBreadth"],
  },
  work_update_knowledge: { input: ({ root, ids }) => ({ projectRoot: root, knowledgeId: ids.rule, title: "Changed" }) },
  work_request_knowledge_candidates: { given: cancelled, input: ({ root }) => ({ projectRoot: root }) },
  work_get_knowledge_candidate_context: { input: ({ ids }) => ({ requestId: ids.candidateRequest }) },
  "work_get_knowledge_candidate_context of a folder": { input: ({ root }) => ({ projectRoot: root }) },
  work_submit_knowledge_candidates: {
    input: ({ ids }) => ({
      requestId: ids.candidateRequest,
      candidates: [{ sourceSessionId: ids.gap, kind: "gotcha", title: "Gate", body: "Shut.", rationale: "Seen." }],
    }),
  },
  work_request_knowledge_page_update: {
    input: ({ root }) => ({ projectRoot: root, slug: "sheds", title: "Sheds", question: "Which?" }),
  },
  work_save_knowledge_page: {
    input: ({ root, ids }) => ({
      projectRoot: root,
      slug: "gates",
      idempotencyKey: "p2",
      sections: [{ heading: "All", content: "Open.", sourceSessionIds: [ids.first] }],
    }),
  },
  work_mark_knowledge_page_checked: {
    copied: (w) => {
      const read = w.user.getKnowledgePageContext({ projectRoot: w.root, slug: "gates" });
      if (!("sessions" in read)) throw new Error(read.outcome);
      return { token: read.reviewToken!, last: read.sessions.at(-1)!.id };
    },
    input: ({ root, found }) => ({
      projectRoot: root,
      slug: "gates",
      reviewToken: found.token,
      throughSessionId: found.last,
    }),
  },
};

/** Requests to an Agent, with what answers them, and the lists of the Web. */
export const REQUEST_WRITES: Readonly<Record<string, WriteEntry>> = {
  work_request_agent_review: {
    given: cancelled,
    input: ({ root }) => ({ projectRoot: root, idempotencyKey: "r" }),
  },
  work_get_agent_review_context: { input: ({ ids }) => ({ requestId: ids.review }) },
  "work_get_agent_review_context of a folder": { input: ({ root }) => ({ projectRoot: root }) },
  work_submit_agent_review_verdicts: {
    supplements: ["completion"],
    copied: ({ user, ids }) => {
      const read = user.getAgentReviewContext({ requestId: ids.review });
      if (read.outcome !== "agent_review_context") throw new Error(read.outcome);
      return { seen: read.items.find(({ id }) => id === ids.decision)!.seen! };
    },
    input: ({ ids, found }) => ({
      requestId: ids.review,
      idempotencyKey: "v",
      complete: true,
      verdicts: [
        {
          itemKind: "decision",
          itemId: ids.decision,
          seen: found.seen,
          verdict: "promote",
          reason: "Seen.",
          knowledge: { kind: "decision", title: "Promoted", body: "Seen." },
        },
      ],
    }),
  },
  work_request_report_synthesis: {
    given: cancelled,
    input: ({ projectId }) => ({ period: "week", projectId, idempotencyKey: "again" }),
  },
  "work_request_report_synthesis of every project": { given: cancelled, input: () => ({ period: "week" }) },
  "work_get_report_context of every project": {
    given: ({ user }) => {
      const asked = user.createReportSynthesisRequest({ period: "month" });
      if (asked.outcome !== "report_synthesis_request") throw new Error(asked.outcome);
      return { request: asked.request.id };
    },
    input: ({ found }) => ({ requestId: found.request }),
  },
  work_get_report_context: { input: ({ ids }) => ({ requestId: ids.report }) },
  work_save_report_summary: { input: ({ ids }) => reportOf(ids.report!, ids.first!) },
  work_retry_report_synthesis: { given: cancelled, input: ({ ids }) => ({ requestId: ids.report }) },
  work_cancel_report_synthesis: { input: ({ ids }) => ({ requestId: ids.report }) },
  work_request_metadata_backfill: { given: cancelled, input: ({ projectId }) => ({ projectId }) },
  "work_request_metadata_backfill of every project": { given: cancelled, input: () => ({}) },
  work_get_metadata_backfill_context: { input: ({ ids }) => ({ requestId: ids.backfill }) },
  work_apply_metadata_backfill: {
    input: ({ ids }) => ({
      requestId: ids.backfill,
      updates: [{ sessionId: ids.gap, changedFiles: ["src/gap.ts"], verification: { status: "passed" } }],
    }),
  },
  work_cancel_metadata_backfill: { input: ({ ids }) => ({ requestId: ids.backfill }) },
  work_request_outstanding_cleanup: {
    given: cancelled,
    input: ({ root }) => ({ projectRoot: root, idempotencyKey: "c" }),
  },
  work_submit_outstanding_cleanup_proposals: {
    input: ({ ids }) => ({
      requestId: ids.cleanup,
      idempotencyKey: "s",
      examinedItemIds: [ids.item],
      proposals: [{ itemId: ids.item, status: "completed", reason: "Seen.", evidenceSessionIds: [ids.second] }],
    }),
  },
  work_resolve_outstanding_items: {
    given: cancelled,
    input: ({ ids }) => ({ sessionId: ids.second, resolvedOutstandingItemIds: [ids.item] }),
  },
};

/** `status` answers for the build on disk, as the server's own entry would. */
export async function connect(store: WorkIntelligenceStore, status?: BuildStatus): Promise<Client> {
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION, undefined, status);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
  return client;
}

/** A server that is a process of its own, on the database at `path`. */
export async function connectProcess(sandbox: BarrierSandbox, path: string): Promise<Client> {
  const client = new Client({ name: "test-client", version: "1.0.0" });
  await client.connect(
    new StdioClientTransport({
      command: process.execPath,
      args: ["--import", sandbox.loaderUrl, SERVER_ENTRY],
      env: sandbox.environment({ WORK_INTELLIGENCE_DB: path }) as Record<string, string>,
      stderr: "ignore",
    }),
  );
  return client;
}

/** An entry is named by its operation, and by what it is asked of where one input does not show both. */
export const operationOf = (name: string): string => name.split(" ")[0]!;

/** The dispatcher of each operation, read from the server's own contracts. */
async function readDispatchers(): Promise<ReadonlyMap<string, string>> {
  const store = new WorkIntelligenceStore(":memory:");
  const client = await connect(store);
  try {
    const text = async (uri: string) => {
      const [content] = (await client.readResource({ uri })).contents;
      return content && "text" in content ? content.text : "";
    };
    const index = await text("work-intelligence://agent/tool-contracts");
    const found = new Map<string, string>();
    for (const name of new Set(index.match(/\bwork_[a-z_]+\b/gu))) {
      const contract = await text(`work-intelligence://agent/tool-contracts/${name}`).catch(() => "");
      const dispatcher = /\bwork_(?:read|write_[a-z]+)\b/u.exec(contract)?.[0];
      if (dispatcher) found.set(name, dispatcher);
    }
    return found;
  } finally {
    await client.close();
    store.close();
  }
}

const dispatchers = await readDispatchers();
const registered = (writes: boolean): readonly string[] =>
  [...dispatchers].flatMap(([name, by]) => (by.startsWith("work_write_") === writes ? [name] : [])).sort();
export const REGISTERED_WRITES = registered(true);
export const REGISTERED_READS = registered(false);

/** Sends the entry's input as an Agent does. */
export async function send(client: Client, name: string, input: object): Promise<Answer> {
  const operation = operationOf(name);
  const result = await client.callTool({
    name: dispatchers.get(operation)!,
    arguments: { operation, arguments: input },
  });
  const [content] = result.content as Array<{ text: string }>;
  let body: unknown = content!.text;
  try {
    body = JSON.parse(content!.text);
  } catch {
    // An error the server does not name is plain text.
  }
  return { failed: result.isError === true, body };
}

export const callOf =
  (name: string): Call =>
  async (w, entry) => {
    const client = await connect(w.store);
    try {
      const input = entry.input(w);
      const first = await send(client, name, input);
      if (!entry.continues || first.failed) return first;
      const cursor = nextPageOf(first.body);
      if (!cursor) return { ...first, body: { first: first.body } };
      const next = await send(client, name, { ...input, [entry.continues]: cursor });
      return { failed: next.failed, body: { first: first.body, next: next.body } };
    } finally {
      await client.close();
    }
  };

/** The options of each operation that no entry of `all` uses. */
export async function unusedOptions(
  all: Readonly<Record<string, WriteEntry>>,
  open: (entry: WriteEntry) => WriteWorld,
): Promise<string[]> {
  const used = new Map<string, Set<string>>();
  for (const [name, entry] of Object.entries(all)) {
    const options = [...Object.keys(entry.input(open(entry))), entry.continues ?? []].flat();
    const operation = operationOf(name);
    used.set(operation, new Set([...(used.get(operation) ?? []), ...options]));
  }
  const store = new WorkIntelligenceStore(":memory:");
  const client = await connect(store);
  try {
    const unused: string[] = [];
    for (const [operation, options] of used) {
      const uri = `work-intelligence://agent/tool-contracts/${operation}`;
      const [content] = (await client.readResource({ uri })).contents;
      const schema = /```json\n([\s\S]*?)```/u.exec(content && "text" in content ? content.text : "")?.[1];
      const { properties } = JSON.parse(schema ?? "{}") as { properties?: object };
      if (!properties) throw new Error(`No schema of ${operation}.`);
      const left = Object.keys(properties).filter((key) => !options.has(key));
      unused.push(...left.map((key) => `${operation} ${key}`));
    }
    return unused;
  } finally {
    await client.close();
    store.close();
  }
}
