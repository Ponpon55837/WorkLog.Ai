import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { buildProjections } from "../helpers/build-projections.js";

/* An excerpt taken from the verification gaps only on a hit that nothing but the gaps matched (#527). */

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

const sections = (part: Record<string, string[]>) => ({
  workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [], ...part },
});

async function ask(record: Record<string, unknown>, gap: string, q: string, paths?: string[]) {
  const base = mkdtempSync(join(tmpdir(), "wi-gaps-excerpt-"));
  cleanups.push(() => rmSync(base, { recursive: true, force: true }));
  const store = new WorkIntelligenceStore(":memory:");
  cleanups.push(() => store.close());
  store.updateProject(store.addProject("Apiary", base).id, { status: "tracked" });
  let serial = 0;
  const save = (extra: Record<string, unknown>) =>
    store.finalizeSession({
      projectRoot: base,
      idempotencyKey: `e${(serial += 1)}`,
      title: "Routine pass",
      summary: "Tidied the workspace.",
      ...extra,
    } as never);
  for (let index = 0; index < 20; index += 1) save({ summary: `Ordinary maintenance ${index} of the comb.` });
  save({ ...record, verification: { status: "passed", gaps: [gap] } });
  buildProjections(store);

  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "search-gaps-excerpt-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());

  const read = async (operation: string) => {
    const result = await client.callTool({
      name: "work_read",
      arguments: {
        operation,
        arguments: { q, projectRoot: base, ...(operation === "work_recall" && paths ? { paths } : {}) },
      },
    });
    const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
    expect(result.isError, text).not.toBe(true);
    const { hits } = JSON.parse(text) as {
      hits: Array<{ matchedIn: string | string[]; excerpt: string; verificationStatus: string }>;
    };
    expect(hits).toHaveLength(1);
    return { ...hits[0]!, matchedIn: [hits[0]!.matchedIn].flat() };
  };
  const [search, recall] = [await read("work_search"), await read("work_recall")];
  expect(search.verificationStatus).toBe("passed");
  return [search, recall];
}

describe("the excerpt of a hit the gaps share", () => {
  it.each([
    [
      "with the title",
      { title: "Wayland scaling", summary: "Tidied the settings panel." },
      "Wayland scaling on two monitors was seen only in a mock",
      "title",
    ],
    [
      "with the work summary",
      {
        title: "Panel",
        ...sections({
          outcomes: ["wayland panel reads the new setting value"],
          decisions: ["scaling follows the system setting value"],
          scope: ["wayland settings page only here"],
          nextSteps: ["scaling release notes to be written"],
        }),
      },
      "wayland scaling works",
      "workSummary",
    ],
    [
      "with a changed file",
      { title: "Panel", changedFiles: ["src/wayland/scaling.ts"] },
      "wayland scaling with two monitors and a long tail of words nobody has looked at yet in any session so far",
      undefined,
    ],
  ])("is not a gap %s", async (_name, record, gap, field) => {
    for (const hit of await ask(record, gap, "wayland scaling")) {
      expect(hit.matchedIn).not.toEqual(["verificationGaps"]);
      if (field) expect(hit.matchedIn[0]).toBe(field);
      expect(hit.excerpt).not.toContain(gap.slice(0, 40));
    }
  });

  it.each([
    ["the words themselves", "wayland scaling", "wayland scaling works on NVIDIA"],
    ["a synonym alone", "endpoint", "The route was never exercised"],
  ])("is the gap when only the gaps matched %s", async (_name, q, gap) => {
    for (const hit of await ask({ title: "Panel" }, gap, q)) {
      expect(hit.matchedIn).toEqual(["verificationGaps"]);
      expect(hit.excerpt).toBe(gap);
    }
  });

  it("is not a gap when a queried path matched too", async () => {
    const gap = "wayland scaling was never tried";
    const [, recall] = await ask({ title: "Panel", changedFiles: ["src/panel.ts"] }, gap, "wayland scaling", [
      "src/panel.ts",
    ]);
    expect(recall!.matchedIn).toEqual(["verificationGaps", "path"]);
    expect(recall!.excerpt).not.toContain(gap);
  });
});
