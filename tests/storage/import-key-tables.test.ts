// The other tables with an idempotency key: two rows under one key, today and with a taken key yielding (#659).
import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ProjectDataTable } from "../../packages/core/src/index.js";
import {
  arriving,
  bringIn,
  exportOf,
  firstComputer,
  KEY,
  nextComputer,
  type Computer,
} from "../helpers/two-computers.js";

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
    const made = on.f.store.recordKnowledge({
      projectRoot: on.root,
      idempotencyKey: KEY,
      kind: "gotcha",
      title: `Rule ${text}`,
      body: `Body ${text}.`,
    });
    expect(made.outcome).toBe("knowledge_recorded");
  },
  session_summary_updates: (on, text) => {
    const made = on.f.store.updateSessionSummary({ sessionId: on.shared, idempotencyKey: KEY, summary: text });
    expect(made.outcome).toBe("summary_updated");
  },
  session_work_summary_updates: (on, text) => {
    const workSummary = { outcomes: [text] };
    const made = on.f.store.updateSessionWorkSummary({
      sessionId: on.shared,
      idempotencyKey: KEY,
      mode: "patch",
      workSummary,
    });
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

/** Both rows made, B's file brought to A: how many rows A has, and the conflicts of the preview. */
function broughtTogether(table: ProjectDataTable, yields: boolean) {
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
  const bundle = exportOf(b);
  const preview = bringIn(a, yields ? arriving(a.f.db, bundle, "yield") : bundle);
  return {
    rows: Number(a.f.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get()!.n),
    conflicts: preview.conflictGroups.map((group) => `${group.table}×${group.count} ${group.category}`).sort(),
  };
}

describe("two rows under one key", () => {
  it.each<[ProjectDataTable, string[]]>([
    ["knowledge", ["knowledge_audit×1 dependency", "knowledge×1 unique"]],
    ["session_summary_updates", ["session_summary_updates×1 unique"]],
    ["session_work_summary_updates", ["session_work_summary_updates×1 unique"]],
    ["knowledge_page_versions", ["knowledge_page_versions×1 unique"]],
    ["session_diagrams", ["session_diagrams×1 unique"]],
    ["agent_review_submissions", ["agent_review_submissions×1 unique"]],
    ["outstanding_cleanup_submissions", ["outstanding_cleanup_submissions×1 unique"]],
  ])("%s: today one is left out, and none is when a taken key yields", (table, conflicts) => {
    expect(broughtTogether(table, false)).toEqual({ rows: 1, conflicts });
    expect(broughtTogether(table, true)).toEqual({ rows: 2, conflicts: [] });
  });
});
