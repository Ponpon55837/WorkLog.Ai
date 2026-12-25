import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

const PROJECT_ROOT = "/fictional/unknown-argument-places";
const CONTRACT_INDEX_URI = "work-intelligence://agent/tool-contracts";
const FAMILY = "work_update_session_";
// A read takes the other key of these pairs as an alias, so sending one there is not an unknown argument.
const READ_ALIASES = ["q", "query", "projectRoot", "projectId"];
const cleanups: Array<() => Promise<void> | void> = [];

type JsonSchema = { properties?: Record<string, JsonSchema>; anyOf?: JsonSchema[] };

/** The keys of an object schema, or of any object a union takes. */
function propertyNames(schema: JsonSchema): string[] {
  return [schema, ...(schema.anyOf ?? [])].flatMap((option) => Object.keys(option.properties ?? {}));
}

async function connect() {
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Fictional", PROJECT_ROOT);
  store.updateProject(project.id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "9.9.9-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "unknown-argument-places", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await server.connect(serverTransport);
  await client.connect(clientTransport);
  cleanups.push(async () => {
    await client.close();
    await server.close();
    store.close();
  });
  const read = async (uri: string) =>
    ((await client.readResource({ uri })).contents as Array<{ text?: string }>)[0]?.text ?? "";
  const names = [...(await read(CONTRACT_INDEX_URI)).matchAll(/^- (work_\w+)(?::|$)/gm)].map((match) => match[1]!);
  const operations = new Map<string, { dispatcher: string; input: JsonSchema }>();
  for (const name of names) {
    const contract = await read(`${CONTRACT_INDEX_URI}/${name}`);
    operations.set(name, {
      dispatcher: contract.match(/\b(work_read|work_write_[a-z]+)\b/)![1]!,
      input: JSON.parse(contract.match(/Input schema[^\n]*\n```json\n([\s\S]*?)\n```/)![1]!) as JsonSchema,
    });
  }
  const errorText = async (name: string, args: Record<string, unknown>) => {
    const result = await client.callTool({
      name: operations.get(name)!.dispatcher,
      arguments: { operation: name, arguments: args },
    });
    expect(result.isError, `${name} ${Object.keys(args).join()}`).toBe(true);
    return (result.content as Array<{ text: string }>)[0]!.text;
  };
  return { operations, errorText };
}

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

describe("unknown MCP arguments", () => {
  it("names the object field that holds the key, for every operation and every such key", async () => {
    const { operations, errorText } = await connect();
    let checked = 0;
    for (const [name, { dispatcher, input }] of operations) {
      const own = propertyNames(input);
      for (const [field, schema] of Object.entries(input.properties ?? {})) {
        for (const key of propertyNames(schema)) {
          if (own.includes(key) || (dispatcher === "work_read" && READ_ALIASES.includes(key))) continue;
          expect(await errorText(name, { [key]: 1 }), `${name} ${key}`).toContain(`\`${field}.${key}\``);
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(20);
  });

  it("names the Session update that takes a key another one was sent, for every such pair", async () => {
    const { operations, errorText } = await connect();
    const family = [...operations].filter(([name]) => name.startsWith(FAMILY));
    expect(family.length).toBeGreaterThanOrEqual(4);
    let checked = 0;
    for (const [name, { input }] of family) {
      const own = propertyNames(input);
      const nested = Object.values(input.properties ?? {}).flatMap(propertyNames);
      for (const [other, sibling] of family) {
        for (const key of propertyNames(sibling.input)) {
          if (other === name || own.includes(key) || nested.includes(key)) continue;
          expect(await errorText(name, { [key]: 1 }), `${name} ${key}`).toMatch(
            new RegExp(`\`${key}\` is not a key here: [^"]*${other}`),
          );
          checked += 1;
        }
      }
    }
    expect(checked).toBeGreaterThan(10);
  });

  it.each([
    ["work_get_context", "sessionId", "`linkedSessionIds` (to read one Session use work_get_session)."],
    ["work_recall", "task", "`q`."],
    ["work_get_file_history", "path", "`paths`."],
  ])("says which key %s takes instead of %s", async (operation, key, instead) => {
    const { errorText } = await connect();
    expect(await errorText(operation, { [key]: "x" })).toContain(`\`${key}\` is not a key here: use ${instead}`);
  });

  it("only lists the accepted keys for a key nothing takes", async () => {
    const { errorText } = await connect();
    const text = await errorText("work_update_session_title", { fictionalKey: 1 });
    expect(text).not.toContain("is not a key here");
    expect(text).toContain("Accepted keys: ");
  });

  it("mentions patch when a work summary without a mode lacks sections", async () => {
    const { errorText } = await connect();
    const text = await errorText("work_update_session_work_summary", {
      sessionId: "fictional-session",
      idempotencyKey: "fictional-patch",
      workSummary: { outcomes: ["Fictional."] },
    });
    expect(text).toContain('send mode=\\"patch\\"');
  });
});
