import { rmSync, writeFileSync } from "node:fs";
import { rename } from "node:fs/promises";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  AGENT_OBSERVATIONS_FILE,
  AgentObservationRecorder,
  readAgentObservations,
} from "../../apps/mcp/src/agent-observation.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

vi.mock("node:fs/promises", async (original) => {
  const actual = await original<typeof import("node:fs/promises")>();
  return { ...actual, rename: vi.fn(actual.rename) };
});

let directory: string;
afterEach(() => rmSync(directory, { recursive: true, force: true }));

describe("an observation write refused by a file lock", () => {
  it("merges again before the retry, keeping what another process wrote meanwhile", async () => {
    directory = makeTemporaryDirectory("wi-observation-lock-");
    const other = { version: 1, observations: { "other-host": { clientName: "other-host" } } };
    vi.mocked(rename).mockImplementationOnce(async () => {
      writeFileSync(join(directory, AGENT_OBSERVATIONS_FILE), JSON.stringify(other));
      throw Object.assign(new Error("in use"), { code: "EPERM" });
    });
    const server = createWorkIntelligenceMcpServer(null, "1.2.3", 1, { code: "TEST", message: "no database" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const recorder = new AgentObservationRecorder({ directory, serverVersion: "1.2.3" });
    recorder.attach(server, serverTransport);
    const client = new Client({ name: "this-host", version: "9.9" });
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    await client.listTools();
    await recorder.settled();
    await client.close();

    expect([...(await readAgentObservations(directory)).keys()]).toEqual(["other-host", "this-host"]);
  });
});
