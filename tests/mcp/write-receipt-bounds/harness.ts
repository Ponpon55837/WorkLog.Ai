import { appendFileSync, mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../../packages/storage/src/index.js";
import { makeTemporaryDirectory } from "../../helpers/temporary-directory.js";

// Shared by the write receipt measurements: one world per path (an in-memory store and a tracked project in its own
// temporary folder), the call through the real dispatcher, and the measure of the answer. Every text is synthetic.

/** The widest legal filler: one UTF-16 unit that serialises as six characters (`\u0001`). */
export const wide = (units: number): string => "\u0001".repeat(units);

/** A one-character-per-unit filler, for inputs that must stay under the 1.5 MB request limit. */
export const plain = (units: number): string => "x".repeat(units);

/** A distinct string of exactly `units` UTF-16 units, all but the trailing number the widest escape. */
export const wideName = (index: number, units = 200): string => (wide(units) + index).slice(-units);

export const times = <T>(count: number, make: (index: number) => T): T[] =>
  Array.from({ length: count }, (_, index) => make(index));

export interface Answer {
  /** `outcome`, else the error code, else the error message of the text answer. */
  outcome: string;
  json: Record<string, unknown>;
  /** Length of the text content. */
  text: number;
  /** Length of `JSON.stringify(structuredContent)`, 0 without one. */
  structured: number;
}

export interface World {
  store: WorkIntelligenceStore;
  root: string;
  projectId: string;
  call: (operation: string, args: Record<string, unknown>) => Promise<Answer>;
  /** A finalized Session written through the store; `overrides` replace the minimal payload's fields. */
  seedSession: (key: string, overrides?: Record<string, unknown>) => { id: string };
  /** A folder of its own under the temporary directory, removed with the world. */
  folder: () => string;
  close: () => Promise<void>;
}

export async function writeOperations(client: Client): Promise<Map<string, string>> {
  const dispatcherOf = new Map<string, string>();
  for (const tool of (await client.listTools()).tools) {
    if (tool.annotations?.readOnlyHint === true) continue;
    const operation = (tool.inputSchema.properties as { operation: { enum: string[] } }).operation;
    for (const name of operation.enum) dispatcherOf.set(name, tool.name);
  }
  return dispatcherOf;
}

export type ServerStatus = ReturnType<NonNullable<Parameters<typeof createWorkIntelligenceMcpServer>[4]>>;

export async function connect(store: WorkIntelligenceStore, status?: () => ServerStatus) {
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION, undefined, status);
  const client = new Client({ name: "receipt-bounds-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return client;
}

export async function openWorld(projectName = wide(120)): Promise<World> {
  const folders: string[] = [];
  const folder = () => {
    const path = makeTemporaryDirectory("wi-receipt-");
    folders.push(path);
    return path;
  };
  const root = folder();
  mkdirSync(join(root, "src"));
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject(projectName, root);
  store.updateProject(project.id, { status: "tracked" });
  const client = await connect(store);
  const dispatcherOf = await writeOperations(client);

  return {
    store,
    root,
    projectId: project.id,
    folder,
    async call(operation, args) {
      const dispatcher = dispatcherOf.get(operation);
      if (!dispatcher) throw new Error(`No write dispatcher serves ${operation}.`);
      const response = await client.callTool({ name: dispatcher, arguments: { operation, arguments: args } });
      const content = response.content as Array<{ text: string }>;
      const json = JSON.parse(content[0]!.text) as Record<string, unknown>;
      const structured = response.structuredContent as Record<string, unknown> | undefined;
      // Both channels carry the same facts: structuredContent is the text's object plus derived Session fields.
      if (structured) expect(structured, operation).toMatchObject(json);
      return {
        outcome: String(json.outcome ?? json.code ?? json.error),
        json,
        text: content.reduce((sum, item) => sum + item.text.length, 0),
        structured: structured ? JSON.stringify(structured).length : 0,
      };
    },
    seedSession(key, overrides = {}) {
      const result = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: key,
        summary: "Synthetic.",
        changedFiles: ["src/a.ts"],
        verification: { status: "passed" },
        ...overrides,
      });
      if (result.outcome !== "finalized") throw new Error(`Seed ${key}: ${result.outcome}`);
      return result.session;
    },
    async close() {
      await client.close();
      store.close();
      for (const path of folders) rmSync(path, { recursive: true, force: true });
    },
  };
}

/** The receipt's size, max(T, S), as the finalize receipt bound measures it; recorded when a file is named. */
export function measure(operation: string, path: string, answer: Answer): number {
  const size = Math.max(answer.text, answer.structured);
  if (process.env.WRITE_RECEIPT_MEASURES) {
    const { text, structured, outcome } = answer;
    const keys = Object.fromEntries(
      Object.entries(answer.json).map(([key, value]) => [key, JSON.stringify(value)?.length ?? 0]),
    );
    appendFileSync(
      process.env.WRITE_RECEIPT_MEASURES,
      `${JSON.stringify({ operation, path, outcome, text, structured, size, keys })}\n`,
    );
  }
  return size;
}

export interface Path {
  name: string;
  /** The outcome (or error code) this path must reach, so a refused input cannot pass as a small answer. */
  outcome: string;
  run: (world: World) => Promise<Answer>;
}

export interface OperationCase {
  operation: string;
  /** The largest legal input this case sends, in words. */
  input: string;
  paths: Path[];
}
