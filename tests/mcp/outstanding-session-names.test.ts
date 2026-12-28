import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { at, fixture } from "../helpers/repro-fixture.js";
import { everyProject } from "../helpers/every-project.js";

it("an item of the Session `__proto__` finds its Session in the dictionary", async () => {
  const f = fixture(),
    o = f.project("dict");
  const id = f.finalize(o, "one", { completedAt: at(1), files: [], nextSteps: ["step one"] });
  const target = new WorkIntelligenceStore(":memory:");
  target.importProjectData({
    bundle: JSON.parse(JSON.stringify(f.store.exportProjectData(everyProject(f.store))).replaceAll(id, "__proto__")),
  });
  target.updateProject(o.id, { status: "tracked" });
  const client = new Client({ name: "t", version: "1.0.0" }),
    [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([
    createWorkIntelligenceMcpServer(target, "0.1.0-test", LATEST_SCHEMA_VERSION).connect(b),
    client.connect(a),
  ]);
  const r: any = await client.callTool({
    name: "work_read",
    arguments: { operation: "work_list_outstanding_items", arguments: {} },
  });
  const page = JSON.parse(r.content[0].text);
  await client.close();
  target.close();
  expect(page.items[0].sourceSessionId).toBe("__proto__");
  expect(Object.keys(page.sessions)).toEqual(["__proto__"]);
});
