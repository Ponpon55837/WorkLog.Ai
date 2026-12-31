import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import type { UpdateKnowledgeInput } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { buildProjections } from "../helpers/build-projections.js";
import { fixture, type Fixture } from "../helpers/repro-fixture.js";

const clients: Client[] = [];

afterEach(async () => {
  for (const client of clients.splice(0)) await client.close();
});

type Json = Record<string, unknown>;
interface Event {
  id: string;
  action: string;
  occurredAt: string;
  changedFields: string[];
  before?: Json;
  after?: Json;
}

const BODY = "Synthetic convention: run the fictional check before every fictional release. ".repeat(30).trim();

async function connect(f: Fixture) {
  buildProjections(f.store);
  const server = createWorkIntelligenceMcpServer(f.store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "knowledge-history-views-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  clients.push(client);
  return async (args: Record<string, unknown>) => {
    const result = await client.callTool({
      name: "work_read",
      arguments: { operation: "work_get_knowledge_history", arguments: args },
    });
    const text = (result.content as Array<{ type: string; text: string }>)[0]!.text;
    return { isError: result.isError === true, length: text.length, text, value: JSON.parse(text) as Json };
  };
}

/** The four cases of #526: created only, confirmation time only, a revised body, archived and restored. */
const CASES = {
  "created only": [],
  "confirmation time only": [{ confirm: true }],
  "body revised": [{ body: `${BODY} Revised.` }],
  "archived and restored": [{ status: "archived" }, { status: "active" }],
} as const satisfies Record<string, ReadonlyArray<Partial<UpdateKnowledgeInput>>>;

function record(f: Fixture, changes: ReadonlyArray<Partial<UpdateKnowledgeInput>>, name = "history") {
  const owner = f.project(name);
  const recorded = f.store.recordKnowledge(
    {
      projectRoot: owner.root,
      idempotencyKey: `${name}-knowledge`,
      kind: "decision",
      title: "Synthetic convention",
      body: BODY,
      appliesTo: ["src/**"],
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  const knowledgeId = recorded.knowledge.id;
  for (const change of changes) {
    const updated = f.store.updateKnowledge({ projectRoot: owner.root, knowledgeId, ...change }, "agent");
    if (updated.outcome !== "knowledge_updated") throw new Error(updated.outcome);
  }
  return { ...owner, knowledgeId };
}

const changesOf = (value: Json) => (value.changes as { items: Event[] }).items;

describe("work_get_knowledge_history view: current and changes (#526)", () => {
  it.each(Object.entries(CASES))(
    "answers both questions as the full history does, in fewer characters: %s",
    async (_name, changes) => {
      const f = fixture();
      const owner = record(f, changes);
      const read = await connect(f);
      const args = { knowledgeId: owner.knowledgeId };
      const full = await read(args);
      const current = await read({ ...args, view: "current" });
      const changed = await read({ ...args, view: "changes" });
      expect(await read({ ...args, view: "full" })).toEqual(full);

      expect(current.value).toEqual({
        outcome: "knowledge_current",
        project: { id: owner.id, name: "Repro history" },
        knowledge: full.value.knowledge,
        seen: expect.any(String),
      });

      const events = (full.value.history as { items: Event[] }).items;
      const shown = changesOf(changed.value);
      expect(changed.value).toMatchObject({ outcome: "knowledge_changes", knowledgeId: owner.knowledgeId });
      expect(shown.map((event) => [event.id, event.action, event.occurredAt, event.changedFields])).toEqual(
        events.map((event) => [event.id, event.action, event.occurredAt, event.changedFields]),
      );
      for (const [index, event] of events.entries()) {
        const view = shown[index]!;
        if (event.action === "created") {
          expect(view.after).toEqual(event.after);
          expect(view).not.toHaveProperty("before");
          continue;
        }
        for (const side of ["before", "after"] as const) {
          const expected = Object.fromEntries(
            event.changedFields
              .filter((field) => event[side]![field] !== undefined)
              .map((field) => [field, event[side]![field]]),
          );
          expect(view[side]).toEqual(expected);
        }
      }
      expect(current.length).toBeLessThan(full.length);
      expect(changed.length).toBeLessThan(full.length);
    },
  );

  it("tells an Agent which change cannot be read, in both views, and still lists the others", async () => {
    const f = fixture();
    const owner = record(f, [{ title: "First wording" }, { title: "Second wording" }]);
    f.db.exec(`UPDATE knowledge_audit SET after_json = 'not json' WHERE changed_fields_json LIKE '%title%'
      AND after_json LIKE '%First wording%'`);
    const read = await connect(f);
    const args = { knowledgeId: owner.knowledgeId };
    for (const [view, list] of [
      ["full", "history"],
      ["changes", "changes"],
    ] as const) {
      const { isError, value } = await read({ ...args, view });
      const page = value[list] as { items: Event[]; total: number };
      expect(isError).toBe(false);
      expect(page.total).toBe(3);
      expect(page.items.map((event) => ("unreadable" in event ? "unreadable" : event.after!.title))).toEqual([
        "Second wording",
        "unreadable",
        "Synthetic convention",
      ]);
      expect(page.items[1]).toMatchObject({ action: "updated", changedFields: ["title"], unreadable: true });
      expect(page.items[1]).not.toHaveProperty("after");
    }
  });

  it("carries no body in the changes of a confirmation or a status change", async () => {
    const f = fixture();
    const owner = record(f, [{ confirm: true }, { status: "archived" }, { status: "active" }]);
    const read = await connect(f);
    const { value } = await read({ knowledgeId: owner.knowledgeId, view: "changes" });
    for (const event of changesOf(value).filter((each) => each.action !== "created"))
      expect(JSON.stringify(event)).not.toContain("Synthetic convention: run");
    expect(changesOf(value)[0]).toMatchObject({ before: { status: "archived" }, after: { status: "active" } });
  });

  it("reads the same rows for the current record after 1 change and after 200", async () => {
    const reads = [1, 200].map((count) => {
      const f = fixture();
      const owner = record(
        f,
        Array.from({ length: count - 1 }, (_, index) => ({ title: `Synthetic convention ${index}` })),
      );
      const { value, totals } = withReadProbe(f.db, () =>
        f.store.getKnowledgeHistory({ knowledgeId: owner.knowledgeId, view: "current" }),
      );
      expect(value.outcome).toBe("knowledge_current");
      return { rows: totals.rows, statements: totals.statements };
    });
    expect(reads[1]).toEqual(reads[0]);
  });

  it("pages changes newest first with the history's cursor, and lists none for a record without history", async () => {
    const f = fixture();
    const owner = record(f, [{ confirm: true }, { body: "Synthetic second body." }]);
    const read = await connect(f);
    const args = { knowledgeId: owner.knowledgeId, view: "changes", limit: 1 };
    const actions: string[][] = [];
    let cursor: string | undefined;
    do {
      const { value } = await read({ ...args, ...(cursor ? { cursor } : {}) });
      expect(changesOf(value)).toHaveLength(1);
      actions.push(changesOf(value)[0]!.changedFields);
      cursor = (value.changes as { completeness?: { nextCursor?: string } }).completeness?.nextCursor;
    } while (cursor);
    expect(actions).toHaveLength(3);
    expect(actions[0]).toContain("body");

    f.db.prepare("DELETE FROM knowledge_audit WHERE knowledge_id = ?").run(owner.knowledgeId);
    expect((await read(args)).value).toEqual({
      outcome: "knowledge_changes",
      knowledgeId: owner.knowledgeId,
      changes: { items: [], total: 0 },
    });
    expect((await read({ knowledgeId: owner.knowledgeId, view: "current" })).value).toMatchObject({
      outcome: "knowledge_current",
      knowledge: { body: "Synthetic second body." },
    });
  });

  it("refuses a cursor with view current, and gates both views by the project", async () => {
    const f = fixture();
    const owner = record(f, []);
    const other = record(f, [], "other");
    const read = await connect(f);
    const refused = await read({ knowledgeId: owner.knowledgeId, view: "current", cursor: "abc" });
    expect(refused.isError).toBe(true);
    expect(refused.text).toContain("cursor does not apply to view current");
    for (const view of ["current", "changes"]) {
      expect((await read({ projectRoot: other.root, knowledgeId: owner.knowledgeId, view })).value.outcome).toBe(
        "not_found",
      );
    }
    f.store.updateProject(owner.id, { status: "paused" });
    for (const view of ["current", "changes"]) {
      const skipped = await read({ knowledgeId: owner.knowledgeId, view });
      expect(skipped.value.outcome).toBe("skipped");
      expect(skipped.text).not.toContain("Synthetic convention");
    }
  });
});
