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
const CONFUSED_KEYS = [
  ...["projectId", "sessionId", "q", "query", "id", "kind", "verdict", "page", "itemPage", "pageSize", "sessionPage"],
  ...["evidencePage", "maxSessions", "task", "path", "mode"],
];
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

/** Two keys a read takes for one value. */
function pairs(one: string, other: string): boolean {
  return READ_ALIASES.indexOf(one) >> 1 === READ_ALIASES.indexOf(other) >> 1;
}

function formErrors(text: string): string[] {
  return (JSON.parse(text) as { details: { formErrors: string[] } }).details.formErrors;
}

/** The one sentence about `key` in an error, up to the next one or the list of accepted keys. */
function hintFor(text: string, key: string): string | undefined {
  const sentences = formErrors(text)[0]!.split(/ (?=`\w+` is not a key here|Accepted keys:)/);
  return sentences.find((sentence) => sentence.startsWith(`\`${key}\` is not a key here`));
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

  it("names a Session update only for a key exactly one other one takes", async () => {
    const { operations, errorText } = await connect();
    const family = [...operations].filter(([name]) => name.startsWith(FAMILY));
    expect(family.length).toBeGreaterThanOrEqual(4);
    let pointed = 0;
    let shared = 0;
    for (const [name, { input }] of family) {
      const keys = new Set(family.flatMap(([, sibling]) => propertyNames(sibling.input)));
      for (const key of [...keys].filter((key) => !propertyNames(input).includes(key))) {
        const takers = family.filter(
          ([other, sibling]) => other !== name && propertyNames(sibling.input).includes(key),
        );
        const named = hintFor(await errorText(name, { [key]: 1 }), key)?.match(/work_update_session_\w+/g) ?? [];
        expect(named, `${name} ${key}`).toEqual(takers.length === 1 ? [takers[0]![0]] : []);
        if (takers.length === 1) pointed += 1;
        else shared += 1;
      }
    }
    expect(pointed).toBeGreaterThan(10);
    expect(shared).toBeGreaterThan(0);
  });

  // Every operation is sent every key any operation declares and does not declare it, ten to a call.
  it("points only at operations and fields that take the key", async () => {
    const { operations, errorText } = await connect();
    const everyKey = new Set(
      [...operations.values()].flatMap(({ input }) =>
        propertyNames(input).concat(Object.values(input.properties ?? {}).flatMap(propertyNames)),
      ),
    );
    let checked = 0;
    for (const [name, { dispatcher, input }] of operations) {
      const unknown = [...everyKey].filter(
        (key) => !propertyNames(input).includes(key) && !(dispatcher === "work_read" && READ_ALIASES.includes(key)),
      );
      for (let start = 0; start < unknown.length; start += 10) {
        const keys = unknown.slice(start, start + 10);
        const text = await errorText(name, Object.fromEntries(keys.map((key) => [key, 1])));
        for (const key of keys) {
          const hint = hintFor(text, key);
          if (!hint) continue;
          // What a parenthesis holds says what something is for; it points nowhere.
          for (const [, quoted, operation] of hint.replace(/ \([^()]*\)/g, "").matchAll(/`([\w.]+)`|\b(work_\w+)/g)) {
            const target = quoted ?? operation!;
            if (target === key) continue;
            checked += 1;
            if (target!.startsWith("work_")) {
              const taker = operations.get(target!)!;
              expect(propertyNames(taker.input), `${name} ${key} -> ${target}`).toContain(key);
              continue;
            }
            const [field, inner] = target!.split(".");
            expect(propertyNames(input), `${name} ${key} -> ${target}`).toContain(field);
            if (inner) expect(propertyNames(input.properties![field!]!), `${name} ${key}`).toContain(inner);
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
  });

  it("names both a field of this operation and the update that takes the key, telling them apart", async () => {
    const { errorText } = await connect();
    expect(hintFor(await errorText("work_update_session_metadata", { summary: "x" }), "summary")).toBe(
      "`summary` is not a key here: use `verification.summary` (Update session metadata) here, " +
        "or call work_update_session_summary (Update a finalized session summary).",
    );
  });

  it("gives a top-level hint to no key of a nested object", async () => {
    const { errorText } = await connect();
    const text = await errorText("work_update_session_metadata", {
      sessionId: "fictional-session",
      verification: { status: "passed", title: "x" },
    });
    expect(text).toContain("Unknown argument(s) in verification: title.");
    expect(text).not.toContain("is not a key here");
  });

  it.each([
    ["work_update_session_metadata", "mode", "`changedFilesMode`."],
    ["work_get_context", "sessionId", "`linkedSessionIds` (to read one Session use work_get_session)."],
    ["work_recall", "task", "`q`."],
    ["work_get_file_history", "path", "`paths`."],
  ])("says which key %s takes instead of %s", async (operation, key, instead) => {
    const { errorText } = await connect();
    expect(await errorText(operation, { [key]: "x" })).toContain(`\`${key}\` is not a key here: use ${instead}`);
  });

  it("leaves the accepted keys out, in at most 300 characters, whenever the one key sent has a hint", async () => {
    const { operations, errorText } = await connect();
    let hinted = 0;
    for (const [name, { input }] of operations) {
      const own = propertyNames(input);
      for (const key of CONFUSED_KEYS) {
        const aliased = operations.get(name)!.dispatcher === "work_read" && READ_ALIASES.includes(key);
        if (own.includes(key) || (aliased && READ_ALIASES.some((alias) => own.includes(alias) && pairs(alias, key)))) {
          continue;
        }
        const [message] = formErrors(await errorText(name, { [key]: "x" }));
        const hint = message!.includes("is not a key here");
        expect(message!.includes("Accepted keys: "), `${name} ${key}`).toBe(!hint);
        if (!hint) continue;
        hinted += 1;
        expect(message!.length, `${name} ${key}`).toBeLessThanOrEqual(300);
      }
    }
    expect(hinted).toBeGreaterThan(100);
  });

  it("lists the accepted keys when one of several keys has no hint", async () => {
    const { errorText } = await connect();
    const [both] = formErrors(await errorText("work_recall", { task: "x", path: "y" }));
    expect(both).toContain("`task` is not a key here: use `q`. `path` is not a key here: use `paths`.");
    expect(both).not.toContain("Accepted keys");
    const [mixed] = formErrors(await errorText("work_recall", { task: "x", fictionalKey: 1 }));
    expect(mixed).toMatch(/`task` is not a key here: use `q`\. Accepted keys: q, paths, projectRoot/);
  });

  it("names no key for a Session's id where the operation takes none", async () => {
    const { errorText } = await connect();
    const text = await errorText("work_get_file_history", {
      projectRoot: PROJECT_ROOT,
      paths: ["a.ts"],
      sessionId: "x",
    });
    expect(text).not.toContain("is not a key here");
    expect(text).toContain("Accepted keys: ");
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
