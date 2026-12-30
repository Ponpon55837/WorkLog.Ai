// The total of the Agent's lists as the MCP gives it (#659): the first answer has it, an answer to a cursor does not,
// and its room is taken before the rows are cut. How it is counted is in tests/storage/agent-list-totals.test.ts.
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { createWorkIntelligenceMcpServer } from "../../apps/mcp/src/server.js";
import { createApiHandler } from "../../apps/server/src/server.js";
import { AGENT_ANSWER_CHARACTERS } from "../../packages/core/src/index.js";
import { LATEST_SCHEMA_VERSION } from "../../packages/storage/src/index.js";
import { at, copyRows, fixture, type Fixture } from "../helpers/repro-fixture.js";

const cleanups: Array<() => unknown> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

interface Value {
  items: unknown[];
  completeness?: { state: string; reason?: string; nextCursor?: string };
  total?: number;
}
interface Answer {
  text: string;
  value: Value;
}

type Row = Record<string, unknown>;
const REQUEST = { scope_type: "project", status: "completed", source_session_ids_json: '["s-1"]' };
const DAY = { period: "day", range_from: "2026-01-01", range_to: "2026-01-01" };

/** A Session, a Knowledge record and one request of each kind, copied `count` times into one project. */
async function world(count: number) {
  const f: Fixture = fixture();
  const owner = f.project("orchard");
  const session = f.finalize(owner, "seed", { completedAt: at(1), files: ["src/a.ts"] });
  f.db.prepare("UPDATE sessions SET verification_json = NULL WHERE id = ?").run(session);
  const recorded = f.store.recordKnowledge(
    {
      projectRoot: owner.root,
      idempotencyKey: "seed",
      kind: "gotcha",
      title: "Orchard rule",
      body: "Orchard rule body.",
      appliesTo: [],
    },
    "agent",
  );
  if (recorded.outcome !== "knowledge_recorded") throw new Error(recorded.outcome);
  const templates: Array<[table: string, row: Row, time: string]> = [
    ["sessions", f.db.prepare("SELECT * FROM sessions").get() as Row, "completed_at"],
    ["knowledge", f.db.prepare("SELECT * FROM knowledge").get() as Row, "updated_at"],
    ["outstanding_cleanup_requests", { status: "completed", item_count: 1 }, "requested_at"],
    ["report_synthesis_requests", { ...REQUEST, ...DAY }, "requested_at"],
    ["metadata_backfill_requests", REQUEST, "requested_at"],
  ];
  f.db.exec("BEGIN");
  for (const [table, row, time] of templates) {
    const template = { ...row, id: "", project_id: owner.id, idempotency_key: "", [time]: "" };
    const add = copyRows(f.db, table, template);
    const made = (f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
    for (let index = made; index < count; index += 1) {
      add({ id: `row-${index}`, idempotency_key: `row-${index}`, [time]: at(2, index % 7) });
    }
  }
  f.db.exec("COMMIT");
  const server = createWorkIntelligenceMcpServer(f.store, "0.1.0-test", LATEST_SCHEMA_VERSION);
  const client = new Client({ name: "agent-list-totals-test", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  cleanups.push(() => client.close());
  const read = async (operation: string, input: Row): Promise<Answer> => {
    const result = await client.callTool({ name: "work_read", arguments: { operation, arguments: input } });
    const text = (result.content as Array<{ text: string }>)[0]!.text;
    expect(result.isError, text).not.toBe(true);
    return { text, value: JSON.parse(text) as Value };
  };
  const walk = async (operation: string, input: Row): Promise<Answer[]> => {
    const answers: Answer[] = [];
    let cursor: string | undefined;
    do {
      const answer = await read(operation, { ...input, ...(cursor ? { cursor } : {}) });
      answers.push(answer);
      cursor = answer.value.completeness?.nextCursor;
    } while (cursor);
    return answers;
  };
  return { ...f, owner, read, walk };
}

const LISTS: Array<[operation: string, input: Row]> = [
  ["work_list_sessions", {}],
  ["work_list_sessions", { q: "session" }],
  ["work_search_knowledge", {}],
  ["work_search_knowledge", { q: "orchard rule" }],
  ["work_search_knowledge", { q: "orchard rule", view: "compact" }],
  ["work_list_outstanding_cleanup_requests", {}],
  ["work_list_report_synthesis_requests", {}],
  ["work_preview_metadata_backfill", {}],
  ["work_list_metadata_backfill_requests", {}],
];

describe("the total of an Agent's list", () => {
  it("is in the first answer alone and is what all answers list, each within the answer's size", async () => {
    const count = 400;
    const { walk } = await world(count);
    for (const [operation, input] of LISTS) {
      const label = `${operation} ${JSON.stringify(input)}`;
      const answers = await walk(operation, input);
      expect(answers.length, label).toBeGreaterThan(1);
      expect(answers[0]!.value.total, label).toBe(count);
      expect(
        answers.reduce((sum, { value }) => sum + value.items.length, 0),
        label,
      ).toBe(count);
      for (const { value } of answers.slice(1)) expect(value, label).not.toHaveProperty("total");
      for (const { text } of answers) expect(text.length, label).toBeLessThanOrEqual(AGENT_ANSWER_CHARACTERS);
      expect(answers[0]!.text, label).not.toContain("textTruncated");
    }
  });

  it("of an empty answer that a search continues is no 0", async () => {
    const { db, owner, read } = await world(2_001);
    db.prepare("UPDATE sessions SET title = 'needle', completed_at = ? WHERE id = 'row-2000'").run(at(-400));
    const { value } = await read("work_list_sessions", { projectId: owner.id, q: "needle" });
    expect(value).toMatchObject({ items: [], total: 1, completeness: { nextCursor: expect.any(String) } });
  });

  it("of the Session list is the REST list's for the same filter", async () => {
    const { store, db, owner, read } = await world(120);
    db.prepare("UPDATE sessions SET voided_at = ? WHERE id IN ('row-3', 'row-40')").run(at(9));
    const api: Server = createServer(createApiHandler(store));
    await new Promise<void>((resolve) => api.listen(0, "127.0.0.1", resolve));
    cleanups.push(() => new Promise((resolve) => api.close(resolve)));
    const { port } = api.address() as AddressInfo;
    const filters: Array<Record<string, string>> = [
      {},
      { q: "session" },
      { q: "seed" },
      { voided: "include" },
      { voided: "only", q: "se" },
    ];
    for (const filter of filters) {
      const query = new URLSearchParams({ projectId: owner.id, ...filter });
      const response = await fetch(`http://127.0.0.1:${port}/api/sessions?${query}`);
      const rest = (await response.json()) as { pageInfo: { total: number } };
      const { value } = await read("work_list_sessions", { projectId: owner.id, limit: 1, ...filter });
      expect(value.total, JSON.stringify(filter)).toBe(rest.pageInfo.total);
      expect(value.total).toBeGreaterThan(0);
    }
  });
});
