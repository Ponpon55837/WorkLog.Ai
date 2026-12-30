// The other tables with an idempotency key: two rows under one key, where a taken key yields (#659).
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ProjectDataTable } from "../../packages/core/src/index.js";
import { bringIn, exportOf, firstComputer, KEY, nextComputer, type Computer } from "../helpers/two-computers.js";

const PAGE = { slug: "hive-inspections", title: "Hive inspections", question: "How are hives inspected?" };
const ARCHITECTURE = JSON.stringify({ version: 1, nodes: [{ id: "hive", label: "Hive" }], edges: [] });

/** Makes one row under KEY on a computer; `text` differs between the two. */
type Write = (on: Computer, text: string) => void;

const pageVersion: Write = (on, text) => {
  const read = on.f.store.getKnowledgePageContext({ projectRoot: on.root, slug: PAGE.slug });
  if (read.outcome !== "knowledge_page_context") throw new Error(read.outcome);
  const saved = on.f.store.saveKnowledgePage({
    projectRoot: on.root,
    slug: PAGE.slug,
    idempotencyKey: KEY,
    reviewToken: read.reviewToken,
    sections: [{ heading: "Frames", content: `Check ${text}.`, sourceSessionIds: [] }],
  });
  expect(saved.outcome).toBe("knowledge_page_saved");
};

/** A request both computers have: made here by the first, and there as its file brings it. */
const REQUESTS = {
  agent_review_submissions: "agent_review_requests",
  outstanding_cleanup_submissions: "outstanding_cleanup_requests",
} as const;

const REQUEST_ID = "00000000-0000-4000-8000-000000000001";

const submission =
  (table: keyof typeof REQUESTS): Write =>
  (on, text) => {
    const results = table === "agent_review_submissions" ? ", results_json" : "";
    on.f.db
      .prepare(
        `INSERT INTO ${table} (id, request_id, project_id, idempotency_key, payload_hash, created_at${results})
         VALUES (?, ?, ?, ?, ?, '2026-01-02T00:00:00.000Z'${results && ", '[]'"})`,
      )
      .run(randomUUID(), REQUEST_ID, on.id, KEY, text);
  };

const WRITES: Partial<Record<ProjectDataTable, Write>> = {
  knowledge: (on, text) => {
    const made = on.f.store.recordKnowledge(
      {
        projectRoot: on.root,
        idempotencyKey: KEY,
        kind: "gotcha",
        title: `Rule ${text}`,
        body: `Body ${text}.`,
      },
      "agent",
    );
    expect(made.outcome).toBe("knowledge_recorded");
  },
  session_summary_updates: (on, text) => {
    const made = on.f.store.updateSessionSummary({ sessionId: on.shared, idempotencyKey: KEY, summary: text });
    expect(made.outcome).toBe("summary_updated");
  },
  session_work_summary_updates: (on, text) => {
    const workSummary = { outcomes: [text] };
    const made = on.f.store.updateSessionWorkSummary(
      {
        sessionId: on.shared,
        idempotencyKey: KEY,
        mode: "patch",
        workSummary,
      },
      "web",
    );
    expect(made.outcome).toBe("work_summary_updated");
  },
  knowledge_page_versions: pageVersion,
  agent_review_submissions: submission("agent_review_submissions"),
  outstanding_cleanup_submissions: submission("outstanding_cleanup_submissions"),
  session_diagrams: (on, text) => {
    const content = { kind: "architecture", formatVersion: 1, title: text, source: ARCHITECTURE } as const;
    const made = on.f.store.attachDiagram({ sessionId: on.shared, idempotencyKey: KEY, ...content });
    expect(made.outcome).toBe("diagram_attached");
  },
};

/** Both rows made, then each file brought to the other computer. */
function twoRows(table: ProjectDataTable) {
  const a = firstComputer();
  if (table === "knowledge_page_versions") a.f.store.requestKnowledgePageUpdate({ projectRoot: a.root, ...PAGE });
  if (table in REQUESTS) {
    a.f.db
      .prepare(
        `INSERT INTO ${REQUESTS[table as keyof typeof REQUESTS]} (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
         VALUES (?, ?, 'request', 'completed', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 0)`,
      )
      .run(REQUEST_ID, a.id);
  }
  const b = nextComputer(a);
  WRITES[table]!(a, "one");
  WRITES[table]!(b, "two");
  return { a, b };
}

const keysOf = (on: Computer, table: ProjectDataTable) =>
  Object.fromEntries(
    (
      on.f.db.prepare(`SELECT id, idempotency_key AS key FROM ${table}`).all() as Array<{ id: string; key: string }>
    ).map(({ id, key }) => [id, key]),
  );

/** A Session whose summary both changed is listed itself; the receipts under it are what is asked here. */
const conflictsOf = (table: ProjectDataTable, { conflictGroups }: ReturnType<typeof bringIn>) =>
  conflictGroups.filter((group) => group.table === table);

describe("two rows under one key", () => {
  it.each<ProjectDataTable>([
    "knowledge",
    "session_summary_updates",
    "session_work_summary_updates",
    "knowledge_page_versions",
    "session_diagrams",
    "agent_review_submissions",
    "outstanding_cleanup_submissions",
  ])("%s: each computer keeps its own under the key and holds the other by its id", (table) => {
    const { a, b } = twoRows(table);
    const [mine] = Object.keys(keysOf(a, table));
    const [theirs] = Object.keys(keysOf(b, table));
    expect(conflictsOf(table, bringIn(a, exportOf(b)))).toEqual([]);
    expect(conflictsOf(table, bringIn(b, exportOf(a)))).toEqual([]);
    expect(keysOf(a, table)).toEqual({ [mine!]: KEY, [theirs!]: `record:${theirs}` });
    expect(keysOf(b, table)).toEqual({ [theirs!]: KEY, [mine!]: `record:${mine}` });
    // Again, and to a third computer: nothing changes, and nothing is left out.
    const before = [exportOf(a), exportOf(b)].map(({ tables }) => tables[table]);
    expect(conflictsOf(table, bringIn(a, exportOf(b)))).toEqual([]);
    expect(conflictsOf(table, bringIn(b, exportOf(a)))).toEqual([]);
    expect([exportOf(a), exportOf(b)].map(({ tables }) => tables[table])).toEqual(before);
    const c = nextComputer(b);
    expect(conflictsOf(table, bringIn(c, exportOf(a)))).toEqual([]);
    expect(Object.keys(keysOf(c, table)).sort()).toEqual([mine, theirs].sort());
  });

  it("a call sent again after the import still finds its own row, and one with other content is refused", () => {
    const { a, b } = twoRows("knowledge");
    bringIn(a, exportOf(b));
    const send = (text: string) =>
      a.f.store.recordKnowledge(
        {
          projectRoot: a.root,
          idempotencyKey: KEY,
          kind: "gotcha",
          title: `Rule ${text}`,
          body: `Body ${text}.`,
        },
        "agent",
      );
    expect(send("one")).toMatchObject({ outcome: "knowledge_recorded", duplicate: true });
    expect(send("two")).toMatchObject({ outcome: "idempotency_conflict" });
  });
});
