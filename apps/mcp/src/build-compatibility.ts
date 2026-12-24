import { createHash } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { mcpContractFingerprint } from "@work-intelligence/shared/mcp-contract-fingerprint";
import { LATEST_SCHEMA_VERSION } from "@work-intelligence/storage";
import type { DisplayLanguage } from "../../../plugins/work-intelligence/scripts/display-language.mjs";
import { COMPLETENESS_RESOURCE_URI } from "./completeness-windows.js";
import { createWorkIntelligenceMcpServer } from "./server.js";

/** What a client of a server speaking `language` reads of the contract. */
async function contractSurface(schemaVersion: number, language: DisplayLanguage) {
  const server = createWorkIntelligenceMcpServer(
    null,
    "build",
    schemaVersion,
    { code: "BUILD_ONLY", message: "build" },
    undefined,
    language,
  );
  const client = new Client({ name: "build-contract", version: "1" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  try {
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const tools = await client.listTools();
    const index = await client.readResource({ uri: "work-intelligence://agent/tool-contracts" });
    const text = index.contents.map((content) => ("text" in content ? content.text : "")).join("\n");
    const operations = [...text.matchAll(/^- (work_\w+)(?::|$)/gm)].map((match) => match[1]).sort();
    if (tools.nextCursor || operations.length === 0) throw new Error("Incomplete MCP compatibility contract snapshot.");
    const contracts = await Promise.all(
      operations.map((operation) =>
        client.readResource({ uri: `work-intelligence://agent/tool-contracts/${operation}` }),
      ),
    );
    const architecture = await client.readResource({ uri: "work-intelligence://agent/architecture-diagram-v1" });
    const completeness = await client.readResource({ uri: COMPLETENESS_RESOURCE_URI });
    return { instructions: client.getInstructions(), tools, index, contracts, architecture, completeness };
  } finally {
    await client.close();
    await server.close();
  }
}

/**
 * compatibilityId = sha256(schemaVersion, surface(L) for every display language L): a function of the sources only. The
 * language of the machine that builds changes the contract text a server serves, never which build is compatible.
 */
export async function computeMcpCompatibility(
  schemaVersion = LATEST_SCHEMA_VERSION,
): Promise<{ compatibilityId: string; schemaVersion: number; contractFingerprint: string }> {
  const surfaces = [];
  for (const language of ["zh-TW", "en-US"] as const) surfaces.push(await contractSurface(schemaVersion, language));
  const compatibilityId = createHash("sha256").update(JSON.stringify({ schemaVersion, surfaces })).digest("hex");
  // The same function a host's observation uses, over the same tools/list, so the two are equal exactly when the contract is.
  const contractFingerprint = mcpContractFingerprint(surfaces[0]!.tools.tools);
  return { compatibilityId, schemaVersion, contractFingerprint };
}
