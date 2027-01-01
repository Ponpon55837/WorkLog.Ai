// A first page whose total leaves out records too long to search says so for the whole list (#659).
import { rmSync } from "node:fs";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { COMPLETENESS_WINDOW_ACTIONS } from "../../apps/mcp/src/completeness-windows.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";
import {
  listSearchOverBoundWarning,
  setListSearchScanProbe,
  widestOverBoundWarning,
  type ListSearchScan,
} from "../../packages/storage/src/list-search-scan.js";
import { buildProjections } from "../helpers/build-projections.js";
import { randomFrom } from "../helpers/random-text.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const RECORDS = 2_001;
const INDEXED_WORD = "quagga";
/** The index replaces U+FFFD, so a word with one is compared record by record. */
const WORD = `${INDEXED_WORD}\ufffd`;
const FILLER = "fictional filler ".repeat(300);

const cleanups: Array<() => Promise<void> | void> = [];

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Answer {
  items: Array<{ id: string }>;
  total?: number;
  completeness?: { state: string; nextCursor?: string; unresumable?: { window: string; examined: number } };
  warnings?: string[];
}

/** `texts[0]` is the newest record; the rest of `count` say nothing of the word. */
async function listOf(operation: "work_list_sessions" | "work_search_knowledge", count: number, texts: string[]) {
  const root = makeTemporaryDirectory("work-intelligence-skipped-total-");
  const store = new WorkIntelligenceStore(":memory:");
  store.updateProject(store.addProject("Synthetic Orchard", root).id, { status: "tracked" });
  const scans: ListSearchScan[] = [];
  setListSearchScanProbe({ maxRowBytes: 2_000, scans });
  for (let index = count - 1; index >= 0; index -= 1) {
    const text = texts[index] ?? "Fictional work.";
    const common = { projectRoot: root, idempotencyKey: `record-${index}`, title: `Synthetic ${index}` };
    if (operation === "work_list_sessions")
      store.finalizeSession({
        ...common,
        summary: text,
        changedFiles: [],
        verification: { status: "passed" },
        completedAt: new Date(Date.UTC(2026, 2, 1) - index * 60_000).toISOString(),
      });
    else store.recordKnowledge({ ...common, kind: "gotcha", body: text }, "agent");
  }
  buildProjections(store);
  scans.length = 0;
  const server = createWorkIntelligenceMcpServer(store, "9.9.9", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "search-skipped-total-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => setListSearchScanProbe(undefined),
    () => store.close(),
    () => client.close(),
  );
  const read = async (args: Record<string, unknown> = {}): Promise<Answer> => {
    const sent = { operation, arguments: { projectRoot: root, q: WORD, ...args } };
    const result = await client.callTool({ name: "work_read", arguments: sent });
    return JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as Answer;
  };
  const walk = async (args: Record<string, unknown> = {}): Promise<Answer[]> => {
    const pages = [await read(args)];
    for (let cursor = pages[0]!.completeness?.nextCursor; cursor; cursor = pages.at(-1)!.completeness?.nextCursor)
      pages.push(await read({ ...args, cursor }));
    return pages;
  };
  return { client, root, store, read, walk, scans };
}

const oldest = (text: string) => Object.assign([] as string[], { [RECORDS - 1]: text });

describe.each(["work_list_sessions", "work_search_knowledge"] as const)("%s", (operation) => {
  it("does not let a first page of none read as nothing there while the last record was not searched", async () => {
    const { walk } = await listOf(operation, RECORDS, oldest(`${FILLER} ${WORD}`));
    const pages = await walk();
    expect(pages[0]).toMatchObject({ items: [], total: 0, completeness: { unresumable: { examined: 1 } } });
    expect(pages[0]!.warnings).toEqual([expect.stringContaining("1 record is longer than")]);
  }, 60_000);

  it("says nothing was left out when the last record was searched and does not hold the word", async () => {
    const { walk } = await listOf(operation, RECORDS, oldest("Fictional end."));
    const pages = await walk();
    expect(pages[0]).toMatchObject({ items: [], total: 0 });
    for (const page of pages) {
      expect(page).not.toHaveProperty("warnings");
      expect(page.completeness ?? {}).not.toHaveProperty("unresumable");
    }
    expect(pages.at(-1)).not.toHaveProperty("completeness");
  }, 60_000);

  it("says on a first page cut short how many of the whole list were not searched, from the count of its total", async () => {
    const long = `${FILLER} ${WORD}`;
    const texts = [WORD, long, WORD, WORD, "Fictional work.", long];
    const { walk, scans } = await listOf(operation, texts.length, texts);
    const [first, ...later] = await walk({ limit: 1 });
    expect(first).toMatchObject({
      items: [{}],
      total: 3,
      completeness: { nextCursor: expect.any(String), unresumable: { examined: 2 } },
      warnings: [expect.stringMatching(/^2 records are longer .*counts the whole list, .*do not add theirs/)],
    });
    // The page and the count; each later page reads itself only.
    expect(scans).toHaveLength(2 + later.length);
    const warned = later.filter((page) => page.warnings);
    expect(warned.length).toBeGreaterThan(0);
    for (const page of warned) expect(page.warnings).toEqual([expect.stringMatching(/counts this page only/)]);
  });

  it("reads a first page that is the whole list once, and says nothing of other pages", async () => {
    const { read, scans } = await listOf(operation, 3, [WORD, `${FILLER} ${WORD}`]);
    const page = await read();
    expect(page).toMatchObject({ items: [{}], total: 1, completeness: { unresumable: { examined: 1 } } });
    expect(page.completeness).not.toHaveProperty("nextCursor");
    expect(page.warnings).toEqual([expect.not.stringMatching(/whole list|this page/)]);
    expect(scans.filter(({ overBound }) => overBound > 0)).toHaveLength(1);
  });

  it("has the total and the records left out of a list that is matched and skipped at random", async () => {
    const next = randomFrom(659);
    for (let round = 0; round < 4; round += 1) {
      const kinds = Array.from({ length: 1 + next(24) }, () => next(3));
      const texts = kinds.map((kind) => ["Fictional work.", WORD, FILLER][kind]!);
      const { walk } = await listOf(operation, texts.length, texts);
      const pages = await walk({ limit: 1 + next(6), ...(round % 2 === 0 ? { q: INDEXED_WORD } : {}) });
      const [matches, skipped] = [1, 2].map((wanted) => kinds.filter((kind) => kind === wanted).length);
      expect(pages[0]!.total, `round ${round}`).toBe(matches);
      expect(pages[0]!.completeness?.unresumable?.examined ?? 0, `round ${round}`).toBe(skipped);
      expect(pages.flatMap(({ items }) => items)).toHaveLength(matches!);
    }
  });
});

it("finds the active Knowledge the list left out by the read its warning names", async () => {
  const texts = [0, 1].map((n) => `${FILLER} ${INDEXED_WORD} ${n}`);
  const { client, root, store, read } = await listOf("work_search_knowledge", 2, texts);
  const [archived] = (await read({ q: "" })).items;
  store.updateKnowledge({ projectRoot: root, knowledgeId: archived!.id, status: "archived" }, "agent");
  const listed = await read({ q: INDEXED_WORD });
  expect(listed).toMatchObject({
    items: [],
    completeness: { unresumable: { window: "knowledge.searchRowBytes", examined: 1 } },
    warnings: [expect.stringMatching(/work_recall, which reads active ones\.$/), expect.anything()],
  });
  expect(COMPLETENESS_WINDOW_ACTIONS["knowledge.searchRowBytes"]).toContain("work_recall");
  const sent = { operation: "work_recall", arguments: { projectRoot: root, q: INDEXED_WORD } };
  const result = await client.callTool({ name: "work_read", arguments: sent });
  const { hits } = JSON.parse((result.content as Array<{ text: string }>)[0]!.text) as { hits: unknown[] };
  expect(hits).toMatchObject([{ type: "knowledge" }]);
  expect(hits).not.toMatchObject([{ id: archived!.id }]);
});

it("reserves the longest form of the warning", () => {
  const scan = { overBound: Number.MAX_SAFE_INTEGER, maxRowBytes: 4 * 1024 * 1024 };
  const forms = [undefined, "list", "page"] as const;
  const lengths = forms.map((counted) => listSearchOverBoundWarning(scan, " Next.", counted)!.length);
  expect(widestOverBoundWarning(scan.maxRowBytes, " Next.")).toHaveLength(Math.max(...lengths));
});

describe.each(["full", "compact"] as const)("the %s Knowledge list's page and its counts", (view) => {
  it("are of one snapshot, whatever another process writes between them", () => {
    const root = makeTemporaryDirectory("work-intelligence-skipped-snapshot-");
    const stores = [0, 1].map(() => new WorkIntelligenceStore(join(root, "work.db")));
    const [reader, writer] = stores as [WorkIntelligenceStore, WorkIntelligenceStore];
    cleanups.push(() => rmSync(root, { recursive: true, force: true }), ...stores.map((store) => () => store.close()));
    writer.updateProject(writer.addProject("Synthetic Orchard", root).id, { status: "tracked" });
    const record = (index: number) =>
      writer.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: `record-${index}`,
          kind: "gotcha",
          title: `Synthetic ${index}`,
          body: "Fictional work.",
        },
        "agent",
      );
    for (let index = 0; index < 3; index += 1) record(index);
    let written = false;
    const weigh = () => {
      if (!written) record(3);
      written = true;
      return 1;
    };
    const budget = { capacity: 1_000, frame: () => 0, weigh };
    const request = { projectRoot: root, q: "Synthetic", limit: 1, budget };
    const answer =
      view === "full" ? reader.searchKnowledgeForAgent(request) : reader.searchKnowledgeCompactForAgent(request);
    expect(written).toBe(true);
    expect(answer).toMatchObject({ outcome: "knowledge", total: 3 });
  });
});
