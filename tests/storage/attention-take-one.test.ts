// One reminder asked for by the record it is about: what the list shows of it, at a cost that does not follow the list.
import { afterEach, describe, expect, it } from "vitest";
import {
  ATTENTION_KINDS,
  type AttentionKind,
  type AttentionPage,
  type AttentionQuery,
} from "../../packages/core/src/index.js";
import { AttentionWalk } from "../../packages/storage/src/attention-walk.js";
import { KnowledgeDoubtReader } from "../../packages/storage/src/knowledge-doubt.js";
import { vmStepsAvailable, withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { AttentionTruth, AttentionWorld, instant, isPutAway, settleAttention } from "../helpers/attention-world.js";

const stores: WorkIntelligenceStore[] = [];
afterEach(() => stores.splice(0).forEach((store) => store.close()));

function opened(seed: number) {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = store.databaseHandle;
  const pages = () => store["knowledgePages"].remindersById();
  const truth = new AttentionTruth(db, pages);
  const world = new AttentionWorld(db, truth, seed);
  const walk = new AttentionWalk(
    db,
    { doubt: new KnowledgeDoubtReader(db), pages, explainFailure: (error) => error },
    { examine: 5_000, now: () => instant(world.now) },
  );
  const page = (query: AttentionQuery): AttentionPage => {
    const answer = walk.page(query);
    if ("outcome" in answer) throw new Error(answer.reason);
    return answer;
  };
  return { db, truth, world, page };
}

const COMPLETE = { state: "complete" };

function sessions(db: WorkIntelligenceStore["databaseHandle"], projectId: string, count: number): void {
  db.prepare(
    `WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM g WHERE i < ?1)
     INSERT INTO sessions (id, project_id, idempotency_key, title, summary, status, completed_at, created_at,
       changed_files_confirmed, verification_json)
     SELECT 's' || i, ?2, 's' || i, 't', 's', 'finalized', ?3, ?3, 1, '{}' FROM g`,
  ).run(count, projectId, instant(1));
}

/** `count` waiting records named x1, x2, … of one project, one Session each. */
const reminders = {
  decision(db: WorkIntelligenceStore["databaseHandle"], projectId: string, count: number) {
    sessions(db, projectId, count);
    db.prepare(
      `WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM g WHERE i < ?1)
       INSERT INTO session_decisions (id, session_id, project_id, position, text, origin, review_status)
       SELECT 'x' || i, 's' || i, ?2, 0, 'd', 'agent_autonomous', 'pending' FROM g`,
    ).run(count, projectId);
  },
  knowledge(db: WorkIntelligenceStore["databaseHandle"], projectId: string, count: number) {
    sessions(db, projectId, count);
    db.prepare(
      `WITH RECURSIVE g(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM g WHERE i < ?1)
       INSERT INTO knowledge (id, project_id, session_id, idempotency_key, kind, title, body, created_at, updated_at)
       SELECT 'x' || i, ?2, 's' || i, 'x' || i, 'gotcha', 't', 'b', ?3, ?3 FROM g`,
    ).run(count, projectId, instant(1));
    db.prepare("UPDATE sessions SET voided_at = ? WHERE project_id = ?").run(instant(2), projectId);
  },
};

function expectEachTaken(
  { db, truth, world, page }: ReturnType<typeof opened>,
  label: string,
  seen: { listed: number; away: number },
): void {
  settleAttention(db);
  const choices = truth.choices();
  const rows = truth.rows().flatMap((row) => (row.projectId === null ? [] : [{ ...row, projectId: row.projectId }]));
  const projects = [...new Set(rows.map(({ projectId }) => projectId))];
  const listed = new Map(
    projects.flatMap((projectId) =>
      ATTENTION_KINDS.flatMap((kind) =>
        page({ projectId, kind, rows: 10_000 }).items.map((entry) => [entry.id, entry] as const),
      ),
    ),
  );
  for (const { id, projectId, kind, sourceId, ...row } of rows) {
    const away = isPutAway({ id, projectId, kind, sourceId, ...row }, choices.get(id), instant(world.now));
    seen[away ? "away" : "listed"] += 1;
    expect(page({ projectId, kind, sourceId }), `${label}: ${id}`).toEqual({
      items: away ? [] : [listed.get(id)],
      completeness: COMPLETE,
      groups: [{ kind, state: expect.stringMatching(/^(complete|pending)$/) as string }],
    });
    const elsewhere = projects.filter((other) => other !== projectId).map((other) => [other, sourceId] as const);
    for (const [of, source] of [[projectId, "none"] as const, ...elsewhere])
      expect(page({ projectId: of, kind, sourceId: source }).items, `${label}: ${source} in ${of}`).toEqual([]);
  }
}

describe("a reminder taken by its source", () => {
  it("is the one the list shows, and none for what is put away, gone or of another project or kind", () => {
    const seen = { listed: 0, away: 0 };
    for (let seed = 1; seed <= 9; seed += 1) {
      const world = opened(seed);
      for (let count = 0; count < 3; count += 1) world.world.project();
      for (let step = 1; step <= 60; step += 1) {
        world.world.step();
        if (step % 20 === 0) expectEachTaken(world, `seed ${seed} step ${step}`, seen);
      }
    }
    expect(Math.min(seen.listed, seen.away)).toBeGreaterThan(20);
  });

  it("says of a kind that cannot be read that it was not", () => {
    const { db, world, page } = opened(3);
    const projectId = world.project();
    settleAttention(db);
    db.exec("DROP TABLE knowledge_page_state");
    expect(page({ projectId, kind: "knowledge_page", sourceId: "p-1" })).toEqual({
      items: [],
      completeness: COMPLETE,
      groups: [{ kind: "knowledge_page", state: "failed" }],
    });
  });

  it.runIf(vmStepsAvailable())("takes the same steps among 20, 2,000 and 20,000 reminders", { timeout: 60_000 }, () => {
    const steps = (kind: AttentionKind) =>
      [20, 2_000, 20_000].map((count) => {
        const { db, world, page } = opened(1);
        const projectId = world.project();
        reminders[kind as keyof typeof reminders](db, projectId, count);
        settleAttention(db);
        expect(page({ projectId, kind, limit: 1 }).total).toBe(count);
        const query = { projectId, kind, sourceId: `x${count}` };
        page(query);
        db.prepare("UPDATE projects SET name = name WHERE id = ?").run(projectId);
        const { value, totals } = withReadProbe(db, () => page(query));
        expect(value.items).toMatchObject([{ kind, sourceId: `x${count}` }]);
        return totals.vmSteps;
      });
    const measured = { decision: steps("decision"), knowledge: steps("knowledge") };
    if (process.env.SHOW_STEPS) process.stderr.write(`${JSON.stringify(measured)}\n`);
    for (const [first, ...later] of Object.values(measured)) expect(later).toEqual(later.map(() => first));
  });
});
