import { describe, expect, it } from "vitest";
import type { AgentReviewedKnowledgeQuery, Completeness } from "../../packages/core/src/index.js";
import { capture, expectBoundedPlan, inBothStatStates } from "../helpers/query-plan.js";
import { fixture, seedKnowledge, type Fixture } from "../helpers/repro-fixture.js";
import { isStampColumn } from "../helpers/stamp-invariant.js";

type Verdict = { knowledge: number; decided: number; outcome?: "applied" | "skipped_stale"; overturned?: boolean };

/**
 * Knowledge `rk-0`… of one project, each with Agent verdict rows written straight into the tables. Every request holds
 * one row per Knowledge, so a Knowledge reviewed twice has two rows in two requests.
 */
function seeded(knowledge: number, verdicts: Verdict[], projects = 1) {
  const f = fixture();
  const owners: Array<{ id: string; root: string }> = [];
  const { owner } = seedKnowledge(f, knowledge, false);
  owners.push(owner);
  for (let index = 1; index < projects; index += 1) {
    const other = f.project(`other-${index}`);
    owners.push(other);
    const template = f.db.prepare("SELECT * FROM knowledge WHERE project_id = ? LIMIT 1").get(owner.id) as Record<
      string,
      unknown
    >;
    const columns = Object.keys(template).filter((column) => !isStampColumn(column));
    const insert = f.db.prepare(
      `INSERT INTO knowledge (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`,
    );
    for (let item = 0; item < knowledge; item += 1) {
      const row: Record<string, unknown> = {
        ...template,
        id: `rk${index}-${item}`,
        idempotency_key: `rk${index}-${item}`,
        project_id: other.id,
      };
      insert.run(...columns.map((column) => row[column] as string | number | null));
    }
  }
  const addRequest = f.db.prepare(
    `INSERT INTO agent_review_requests (id, project_id, idempotency_key, status, requested_at, completed_at, item_count)
     VALUES (?, ?, ?, 'completed', '2030-01-01T00:00:00.000Z', '2030-01-01T00:00:00.000Z', 0)`,
  );
  const addItem = f.db.prepare(
    `INSERT INTO agent_review_request_items
       (id, request_id, project_id, item_kind, item_id, position, fingerprint, verdict, outcome, reason, decided_at, overturned_at)
     VALUES (?, ?, ?, 'knowledge', ?, 0, 'f', 'confirm', ?, 'Synthetic reason.', ?, ?)`,
  );
  f.db.exec("BEGIN");
  owners.forEach((project, projectIndex) => {
    verdicts.forEach((verdict, index) => {
      const suffix = `${projectIndex}-${String(index).padStart(5, "0")}`;
      const knowledgeId = projectIndex === 0 ? `rk-${verdict.knowledge}` : `rk${projectIndex}-${verdict.knowledge}`;
      addRequest.run(`rq-${suffix}`, project.id, `rq-${suffix}`);
      const decided = new Date(Date.UTC(2030, 0, 1) + verdict.decided * 2000 + projectIndex * 1000).toISOString();
      addItem.run(
        `ri-${suffix}`,
        `rq-${suffix}`,
        project.id,
        knowledgeId,
        verdict.outcome ?? "applied",
        decided,
        verdict.overturned ? decided : null,
      );
    });
  });
  f.db.exec("COMMIT");
  return { f, owners };
}

function nextOf(completeness: Completeness): string | undefined {
  return completeness.state === "partial" && "nextCursor" in completeness ? completeness.nextCursor : undefined;
}

function walk(f: Fixture, input: AgentReviewedKnowledgeQuery) {
  const ids: string[] = [];
  // The exact total comes with the first page only; a cursor call answers with its list.
  const totals: Array<number | undefined> = [];
  let cursor: string | undefined;
  do {
    const page = f.store.listAgentReviewedKnowledge({ ...input, cursor });
    if (page.outcome !== "agent_reviewed_knowledge") throw new Error(`Expected reviewed Knowledge: ${page.outcome}`);
    ids.push(...page.items.map((item) => `${item.knowledge.id}@${item.reviewedAt}`));
    totals.push(page.total);
    cursor = nextOf(page.completeness);
  } while (cursor);
  return { ids, totals };
}

describe("reviewed Knowledge cursor (agentReview.reviewedKnowledge)", () => {
  it("walks every standing verdict of every tracked project once, latest first, with the exact total", () => {
    // 260 Knowledge reviewed once, in pairs of one decision time.
    const verdicts = Array.from({ length: 260 }, (_, index) => ({ knowledge: index, decided: Math.floor(index / 2) }));
    const { f } = seeded(260, verdicts, 2);
    const listed = walk(f, { limit: 200 });
    expect(listed.ids).toHaveLength(520);
    expect(new Set(listed.ids).size).toBe(520);
    expect(listed.totals).toEqual([520, undefined, undefined]);
    const order = f.db
      .prepare(
        `SELECT item_id || '@' || decided_at AS id FROM agent_review_request_items
         ORDER BY decided_at DESC, id DESC`,
      )
      .all()
      .map((row) => (row as { id: string }).id);
    expect(listed.ids).toEqual(order);
  });

  it("lists only the newest applied verdict per Knowledge, skipping overturned, stale and deleted ones", () => {
    const verdicts: Verdict[] = [
      { knowledge: 0, decided: 1 },
      { knowledge: 0, decided: 5 },
      // Same time as the one above: the larger row ID stands.
      { knowledge: 0, decided: 5 },
      { knowledge: 1, decided: 2 },
      { knowledge: 1, decided: 9, overturned: true },
      { knowledge: 2, decided: 3, outcome: "skipped_stale" },
      { knowledge: 3, decided: 4 },
      ...Array.from({ length: 30 }, (_, index) => ({ knowledge: 4 + index, decided: 10 + index })),
    ];
    const { f, owners } = seeded(40, verdicts);
    f.db.prepare("DELETE FROM knowledge WHERE id = 'rk-3'").run();
    const listed = walk(f, { projectRoot: owners[0]!.root, limit: 7 });
    const standing = [...Array.from({ length: 30 }, (_, index) => `rk-${33 - index}`), "rk-0", "rk-1"];
    expect(listed.ids.map((id) => id.split("@")[0])).toEqual(standing);
    expect(new Set(listed.totals)).toEqual(new Set([32, undefined]));
    expect(listed.totals[0]).toBe(32);
    const first = f.store.listAgentReviewedKnowledge({ projectRoot: owners[0]!.root, limit: 50 });
    if (first.outcome !== "agent_reviewed_knowledge") throw new Error("Expected reviewed Knowledge.");
    expect(first.items.find((item) => item.knowledge.id === "rk-0")?.requestId).toBe("rq-0-00002");
  });

  it("refuses a cursor of another project or of all projects", () => {
    const verdicts = Array.from({ length: 12 }, (_, index) => ({ knowledge: index, decided: index }));
    const { f, owners } = seeded(12, verdicts, 2);
    const first = f.store.listAgentReviewedKnowledge({ projectRoot: owners[0]!.root, limit: 5 });
    if (first.outcome !== "agent_reviewed_knowledge") throw new Error("Expected reviewed Knowledge.");
    const cursor = nextOf(first.completeness);
    expect(cursor).toBeDefined();
    expect(f.store.listAgentReviewedKnowledge({ projectRoot: owners[1]!.root, cursor })).toMatchObject({
      outcome: "invalid_cursor",
    });
    expect(f.store.listAgentReviewedKnowledge({ cursor })).toMatchObject({ outcome: "invalid_cursor" });
  });

  it("reads each project's page through its index, without sorting, with and without statistics", () => {
    const verdicts = Array.from({ length: 300 }, (_, index) => ({
      knowledge: index % 150,
      decided: index,
      ...(index % 7 === 0 ? { outcome: "skipped_stale" as const } : {}),
    }));
    const { f, owners } = seeded(150, verdicts, 2);
    inBothStatStates(f.db, (state) => {
      const calls = capture(f.db, /FROM agent_review_request_items i\b/, () => {
        f.store.listAgentReviewedKnowledge({ projectRoot: owners[0]!.root, limit: 20 });
        f.store.listAgentReviewedKnowledge({ limit: 20 });
      });
      const pages = calls.filter((call) => !/COUNT\(\*\)/.test(call.sql));
      expect(pages.length, state).toBe(3);
      for (const call of pages) {
        const index = /^idx_agent_review_items_project_kind_decided$/;
        expectBoundedPlan(f.db, call, { index, columns: ["project_id"] }, state);
      }
    });
  });
});
