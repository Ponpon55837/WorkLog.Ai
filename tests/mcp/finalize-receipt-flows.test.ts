import { mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { LATEST_SCHEMA_VERSION, WorkIntelligenceStore } from "../../packages/storage/src/index.js";

// The finalize receipt carries codes, counts and ids, never text. Each test starts from a receipt and follows what the
// work_finalize_session contract tells the Agent to call, to prove the detail the receipt no longer echoes can be
// read back, with real tool calls through the MCP exit.

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function connect() {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), "work-intelligence-receipt-flow-")));
  const store = new WorkIntelligenceStore(":memory:");
  const project = store.addProject("Receipt flows", root);
  store.updateProject(project.id, { status: "tracked" });
  const server = createWorkIntelligenceMcpServer(store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "receipt-flow-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(
    () => rmSync(root, { recursive: true, force: true }),
    () => store.close(),
    () => client.close(),
  );
  const call = async <T = Record<string, any>>(name: string, operation: string, args: Record<string, unknown>) => {
    const response = await client.callTool({ name, arguments: { operation, arguments: args } });
    expect(response.isError, JSON.stringify(response.content)).not.toBe(true);
    return JSON.parse((response.content as Array<{ text: string }>)[0]!.text) as T;
  };
  const finalize = (args: Record<string, unknown>) => call("work_write_idempotent", "work_finalize_session", args);
  const payload = (key: string, extra: Record<string, unknown> = {}) => ({
    projectRoot: root,
    idempotencyKey: key,
    title: `Title ${key}`,
    summary: `Summary ${key}.`,
    workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: [] },
    changedFiles: [],
    verification: { status: "passed" },
    ...extra,
  });
  return { root, store, call, finalize, payload };
}

type Page = {
  items: Array<{ id: string; sourceSessionId: string; text: string }>;
  total?: number;
  completeness?: { state: string; nextCursor?: string };
};

describe("receipt pointers lead to the record, through the tools the contract names", () => {
  it("one source with several pending items: the receipt lists their ids, the list names them, one is resolved and the rest stay", async () => {
    const { root, call, finalize, payload } = await connect();
    const texts = ["Rotate the signing certificate.", "Confirm the ledger export header.", "Archive the old panel."];
    const source = await finalize(
      payload("flow-source", {
        completedAt: "2026-01-01T10:00:00.000Z",
        workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: texts },
      }),
    );
    const actor = await finalize(
      payload("flow-actor", { completedAt: "2026-01-02T10:00:00.000Z", parentSessionId: source.session.id }),
    );

    const pointers = actor.continued.items as Array<{ id: string; sourceSessionId: string }>;
    expect(pointers).toHaveLength(3);
    expect(new Set(pointers.map((pointer) => pointer.sourceSessionId))).toEqual(new Set([source.session.id]));
    expect(JSON.stringify(actor)).not.toContain("signing certificate");

    // The text is one call away: the source Session, then its items.
    const listed = await call<Page>("work_read", "work_list_outstanding_items", { projectRoot: root });
    expect(listed.items.map((item) => item.text).sort()).toEqual([...texts].sort());
    expect(pointers.map((pointer) => pointer.id).sort()).toEqual(listed.items.map((item) => item.id).sort());

    const target = listed.items.find((item) => item.text === texts[1])!;
    const resolved = await call("work_write_overwrite", "work_resolve_outstanding_items", {
      sessionId: actor.session.id,
      resolvedOutstandingItemIds: [target.id],
    });
    expect(resolved).toMatchObject({ outcome: "outstanding_items_resolved", resolved: 1, alreadyApplied: 0 });
    const after = await call<Page>("work_read", "work_list_outstanding_items", { status: "pending" });
    expect(after.items.map((item) => item.text).sort()).toEqual([texts[0], texts[2]].sort());
  });

  it("the target is on a later page: the receipt omits what does not fit, and the list reaches it by cursor", async () => {
    const { root, call, finalize, payload } = await connect();
    const steps = Array.from({ length: 20 }, (_, index) => `Verify the fictional ledger check number ${index}.`);
    const source = await finalize(
      payload("flow-pages-source", {
        completedAt: "2026-01-01T10:00:00.000Z",
        workSummary: { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: steps },
      }),
    );
    const actor = await finalize(
      payload("flow-pages-actor", { completedAt: "2026-01-02T10:00:00.000Z", parentSessionId: source.session.id }),
    );
    const shown = (actor.continued.items as Array<{ id: string }>).map((pointer) => pointer.id);
    expect(actor.continued.omitted).toBeGreaterThan(0);
    expect(shown.length + actor.continued.omitted).toBe(steps.length);
    expect(JSON.stringify(actor).length).toBeLessThanOrEqual(2_000);

    // Walk the list three at a time until the target, the last item, appears on a later page.
    const target = steps[steps.length - 1]!;
    let cursor: string | undefined;
    let pages = 0;
    let found: Page["items"][number] | undefined;
    do {
      const page: Page = await call<Page>("work_read", "work_list_outstanding_items", {
        projectRoot: root,
        limit: 3,
        ...(cursor ? { cursor } : {}),
      });
      pages += 1;
      found ??= page.items.find((item) => item.text === target);
      cursor = page.completeness?.state === "partial" ? page.completeness.nextCursor : undefined;
    } while (cursor && !found);
    expect(pages).toBeGreaterThan(1);
    expect(found).toBeDefined();
    const resolved = await call("work_write_overwrite", "work_resolve_outstanding_items", {
      sessionId: actor.session.id,
      resolvedOutstandingItemIds: [found!.id],
    });
    expect(resolved).toMatchObject({ outcome: "outstanding_items_resolved", resolved: 1, alreadyApplied: 0 });
    const closed = await call<Page>("work_read", "work_list_outstanding_items", { status: "completed" });
    expect(closed.items.map((item) => item.id)).toEqual([found!.id]);
  });

  it("a code that names no id (not_found) is answered by the position it came in, and the list says what is pending", async () => {
    const { root, call, finalize, payload } = await connect();
    await finalize(
      payload("flow-unknown-source", {
        workSummary: {
          outcomes: ["Done."],
          scope: [],
          decisions: [],
          verification: [],
          nextSteps: ["Keep this open."],
        },
      }),
    );
    const real = (await call<Page>("work_read", "work_list_outstanding_items", { projectRoot: root })).items[0]!;
    const mine = ["not-an-item-0123456789", real.id, "not-an-item-9876543210"];
    const receipt = await finalize(payload("flow-unknown", { resolvedOutstandingItemIds: mine }));
    expect(receipt.unresolved.items).toEqual([
      { list: "resolvedOutstandingItemIds", code: "not_found", index: 0 },
      { list: "resolvedOutstandingItemIds", code: "not_found", index: 2 },
    ]);
    expect(JSON.stringify(receipt)).not.toContain("not-an-item");
  });

  it("changedFiles whose status is unknown: the receipt counts them, work_get_session (handoff) lists the paths", async () => {
    const { call, finalize, payload } = await connect();
    const receipt = await finalize(payload("flow-files", { changedFiles: ["src/a.ts", "src/b.ts"] }));
    expect(receipt.next).toContain("change_status_missing");
    expect(receipt.counts.changeStatusMissing).toBe(2);
    expect(JSON.stringify(receipt)).not.toContain("src/a.ts");
    const session = await call("work_read", "work_get_session", { sessionId: receipt.session.id, view: "handoff" });
    // The entries that lack a status are the ones change_status_missing counts.
    const files = session.session.files as Array<{ path: string; status?: string }>;
    expect(files.filter((file) => file.status === undefined).map((file) => file.path)).toEqual([
      "src/a.ts",
      "src/b.ts",
    ]);
    expect(JSON.stringify(session.session.files)).toContain("src/a.ts");
    expect(JSON.stringify(session.session.files)).toContain("src/b.ts");
  });

  it("a link or a Knowledge id the store did not write is named by its place: work_get_session shows what the record holds", async () => {
    const { call, finalize, payload } = await connect();
    const receipt = await finalize(
      payload("flow-warnings", {
        parentSessionId: "no-such-session",
        appliedKnowledgeIds: ["no-such-knowledge"],
      }),
    );
    expect(receipt.unresolved).toEqual({
      items: [
        { list: "parentSessionId", code: "related_not_found" },
        { list: "appliedKnowledgeIds", code: "not_found", index: 0 },
      ],
    });
    expect(JSON.stringify(receipt)).not.toContain("no-such-");
    const session = await call("work_read", "work_get_session", { sessionId: receipt.session.id });
    expect(session.links.items).toEqual([]);
    expect(JSON.stringify(session)).not.toContain("no-such-knowledge");
  });

  it("an externalSessionId of 91 characters never reaches the receipt", async () => {
    const { finalize, payload } = await connect();
    const external = `session:${"0123456789abcdef".repeat(5)}`.padEnd(91, "-");
    expect(external).toHaveLength(91);
    const receipt = await finalize(payload("flow-external", { externalSessionId: external }));
    expect(JSON.stringify(receipt)).not.toContain(external.slice(0, 30));
    expect(receipt.session.id).not.toBe(external);
  });
});
