import type { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { connect, openWorld } from "./write-receipt-bounds/harness.js";

const OPERATION = "work_export_report";
const CONTRACT_URI = `work-intelligence://agent/tool-contracts/${OPERATION}`;
const DATE = "2026-01-01";

type World = Awaited<ReturnType<typeof openWorld>>;

let world: World;
let client: Client;

async function run(args: object): Promise<{ isError: boolean; text: string }> {
  const result = await client.callTool({ name: "work_read", arguments: { operation: OPERATION, arguments: args } });
  return { isError: result.isError === true, text: (result.content as Array<{ text: string }>)[0]!.text };
}

beforeAll(async () => {
  world = await openWorld("Synthetic");
  world.seedSession("s1");
  client = await connect(world.store);
});

afterAll(async () => {
  await client.close();
  await world.close();
});

describe("the arguments of a report export", () => {
  it("lists only those that change the export", async () => {
    const { contents } = await client.readResource({ uri: CONTRACT_URI });
    const contract = (contents as Array<{ text: string }>)[0]!.text;
    expect(contract).toContain('"evidenceKind"');
    expect(contract).not.toMatch(/evidencePage/);
  });

  it.each(["evidencePage", "evidencePageSize"])("refuses %s, for an export holds all evidence", async (key) => {
    const { isError, text } = await run({ period: "day", date: DATE, format: "json", [key]: 2 });
    expect(isError).toBe(true);
    expect(text).toContain(key);
  });

  it("still exports with its evidence filter", async () => {
    const { isError, text } = await run({ period: "day", date: DATE, format: "json", evidenceKind: "handoff" });
    expect(isError).toBe(false);
    expect(JSON.parse(text)).toMatchObject({ outcome: "report_export", format: "json" });
  });
});
