import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterAll, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importThrough } from "../helpers/import-paths.js";
import { seedProjectDataWorld } from "../storage/project-data-world.js";
import { everyProject } from "../helpers/every-project.js";

// #659: a repeated key of an imported JSON value reads one way in MCP, REST and the list's SQL filter. Synthetic data.

const directory = mkdtempSync(join(tmpdir(), "work-intelligence-duplicate-keys-"));

afterAll(() => rmSync(directory, { recursive: true, force: true }));

describe.each(IMPORT_PATHS)("an imported value with a repeated key (%s)", (path) => {
  it("is the last one in the MCP handoff, over REST and to the list filter", async () => {
    const world = seedProjectDataWorld(mkdtempSync(join(directory, `${path}-`)));
    const bundle = world.store.exportProjectData(everyProject(world.store));
    world.store.close();
    for (const row of bundle.tables.sessions)
      row.verification_json = '{"status":"passed","status":"failed","gaps":["first"],"gaps":["last"]}';
    const store = new WorkIntelligenceStore(":memory:");
    importThrough(path, store, bundle);
    for (const project of store.listProjects()) store.updateProject(project.id, { status: "tracked" });
    const id = String(bundle.tables.sessions[0]!.id);
    const verification = { status: "failed", gaps: ["last"] };

    const http = createServer(createApiHandler(store));
    await new Promise<void>((resolve) => http.listen(0, "127.0.0.1", resolve));
    const address = http.address();
    if (!address || typeof address === "string") throw new Error("The test API has no TCP address.");
    const get = async (route: string): Promise<string> =>
      (await fetch(`http://127.0.0.1:${address.port}${route}`)).text();
    expect(JSON.parse(await get(`/api/sessions/${id}`))).toMatchObject({ session: { verification } });
    expect(await get("/api/sessions?verification=failed&limit=100")).toContain(id);
    expect(await get("/api/sessions?verification=passed&limit=100")).not.toContain(id);
    await new Promise<void>((resolve) => http.close(() => resolve()));

    const client = new Client({ name: "test-client", version: "1.0.0" });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    const result = await client.callTool({
      name: "work_read",
      arguments: { operation: "work_get_session", arguments: { sessionId: id, view: "handoff" } },
    });
    const [content] = result.content as Array<{ text: string }>;
    expect(JSON.parse(content!.text)).toMatchObject({ session: { verification } });
    await client.close();
    store.close();
  });
});
