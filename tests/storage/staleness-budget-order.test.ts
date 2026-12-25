import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it, vi } from "vitest";
import { setAppliesToBudgetProbe, type AppliesToBudget } from "../../packages/storage/src/applies-to-match.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

// #659 mcp-a round 5, L2 (advice-p1-closeout 1.5): the staleness check of a project shares one match budget across its
// Knowledge, so N rows of 100 globs of 4,096 characters each (the most an import accepts) can use it up before 40
// ordinary rows. Which rows are left unchecked follows each consumer's order: the Web list goes newest first, the
// in-doubt list and the Agent review it feeds go oldest first. Today's contract, asserted here for every consumer: each
// row has a result or is marked unchecked (never a wrong "fresh"), an unchecked answer is not remembered, and reading
// again gives the same answer. A case with 40 large rows takes about 13 s on a development machine; the timeout leaves
// room for slower runners. The target (all 40 ordinary rows computed) is
// tests/redesign/open/issue-659-staleness-order.test.ts. Synthetic data only.

const ROOT_A = "/wi-fixture/staleness-order/a";
const ROOT_B = "/wi-fixture/staleness-order/b";
const NORMAL = 40;
const stores: WorkIntelligenceStore[] = [];

afterEach(() => {
  setAppliesToBudgetProbe(undefined);
  vi.useRealTimers();
  for (const store of stores.splice(0)) store.close();
});

const globs = (salt: string) =>
  Array.from({ length: 100 }, (_, entry) => `docs/${salt}${entry}/${"a".repeat(4_096)}`.slice(0, 4_090) + "/*.md");

type Arrangement = "first" | "last" | "interleaved" | "other project";

/** 40 ordinary Knowledge of project A that later Sessions touch, and `big` rows created in the given place. */
function seeded(big: number, arrangement: Arrangement) {
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const db = (store as unknown as { db: DatabaseSync }).db;
  const a = store.addProject("Synthetic order A", ROOT_A);
  const b = store.addProject("Synthetic order B", ROOT_B);
  store.updateProject(a.id, { status: "tracked" });
  store.updateProject(b.id, { status: "tracked" });
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2031, 2, 1));
  const record = (root: string, key: string, appliesTo: string[]) => {
    vi.setSystemTime(Date.now() + 60_000);
    const recorded = store.recordKnowledge({
      projectRoot: root,
      idempotencyKey: key,
      kind: "gotcha",
      title: `Synthetic rule ${key}`,
      body: "Synthetic.",
      appliesTo,
    });
    if (recorded.outcome !== "knowledge_recorded") throw new Error(`Could not record ${key}.`);
    return recorded.knowledge.id;
  };
  const normals: string[] = [];
  const bigs: string[] = [];
  const addNormal = (index: number) => normals.push(record(ROOT_A, `normal-${index}`, [`src/m${index}/*.ts`]));
  const addBig = (index: number) => {
    const id = record(arrangement === "other project" ? ROOT_B : ROOT_A, `big-${index}`, ["docs/x.md"]);
    db.prepare("UPDATE knowledge SET applies_to_json = ? WHERE id = ?").run(JSON.stringify(globs(`b${index}-`)), id);
    bigs.push(id);
  };
  if (arrangement === "first") for (let index = 0; index < big; index += 1) addBig(index);
  for (let index = 0; index < NORMAL; index += 1) {
    addNormal(index);
    if (arrangement === "interleaved" && index < big) addBig(index);
  }
  if (arrangement === "last" || arrangement === "other project")
    for (let index = 0; index < big; index += 1) addBig(index);
  if (arrangement === "interleaved") for (let index = NORMAL; index < big; index += 1) addBig(index);
  for (const root of [ROOT_A, ROOT_B]) {
    for (let session = 0; session < 10; session += 1) {
      vi.setSystemTime(Date.now() + 60_000);
      const finalized = store.finalizeSession({
        projectRoot: root,
        idempotencyKey: `${root}-session-${session}`,
        title: `Synthetic change ${session}`,
        summary: "Synthetic.",
        changedFiles: Array.from({ length: 4 }, (_, file) => `src/m${(session * 4 + file) % NORMAL}/f${file}.ts`),
      });
      if (finalized.outcome !== "finalized") throw new Error("Could not finalize.");
    }
  }
  return { store, db, projectId: a.id, normals: new Set(normals), bigs: new Set(bigs) };
}

/**
 * Runs `read` and says whether it computed anything (a remembered answer creates no budget) and how many units it
 * charged. Every budget stays within its limit, so the work is bounded by the budget whatever the rows; the timeout of
 * these tests is a runner setting, not the bound.
 */
function counted<T>(read: () => T): { value: T; computed: boolean; units: number } {
  const budgets: AppliesToBudget[] = [];
  setAppliesToBudgetProbe(budgets);
  try {
    const value = read();
    for (const budget of budgets) expect(budget.units).toBeLessThanOrEqual(budget.limit);
    return { value, computed: budgets.length > 0, units: budgets.reduce((total, budget) => total + budget.units, 0) };
  } finally {
    setAppliesToBudgetProbe(undefined);
  }
}

type Fixture = ReturnType<typeof seeded>;

/** The Web Knowledge list: each listed row's staleness, by ID. */
function webList({ store }: Fixture) {
  const result = store.searchKnowledge({ projectRoot: ROOT_A, limit: 100 });
  if (result.outcome !== "knowledge") throw new Error("Expected the Knowledge list.");
  return new Map(
    result.items.map((item) => [
      item.id,
      item.stalenessUnchecked ? "unchecked" : item.possiblyStale ? "stale" : ("not stale" as string),
    ]),
  );
}

/** The in-doubt list behind attention: the stale rows it lists and how many rows it could not check. */
function inDoubt({ store }: Fixture, projectId: string | undefined) {
  const service = (store as unknown as { knowledgeService: { inDoubt(id?: string): unknown } }).knowledgeService;
  const result = service.inDoubt(projectId) as {
    items: Array<{ id: string; possiblyStale?: unknown }>;
    unchecked: number;
  };
  return {
    stale: result.items.filter((item) => item.possiblyStale).map((item) => item.id),
    unchecked: result.unchecked,
  };
}

/** A new Agent review request: the Knowledge in its snapshot and how many rows it says it could not check. */
function agentReview({ store, db }: Fixture, key: string) {
  const result = store.requestAgentReview({ projectRoot: ROOT_A, idempotencyKey: key });
  if (result.outcome === "agent_review_unchecked")
    return { knowledge: [], unchecked: result.unchecked.comparisonBudget };
  if (result.outcome !== "agent_review_request") throw new Error(`Expected a review request, got ${result.outcome}.`);
  const knowledge = (
    db
      .prepare("SELECT item_id FROM agent_review_request_items WHERE request_id = ? AND item_kind = 'knowledge'")
      .all(result.request.id) as Array<{ item_id: string }>
  ).map((row) => row.item_id);
  store.cancelAgentReviewRequest(result.request.id);
  return { knowledge, unchecked: result.unchecked?.comparisonBudget ?? 0 };
}

const COUNTS = [0, 5, 20, 40];
// The units the Web list charges for the 40 ordinary rows alone, from the first arrangement that runs
// (149,240 on Linux; the root's spelling differs by platform, so it is not a constant).
let normalOnlyUnits: number | undefined;
const ARRANGEMENTS: Arrangement[] = ["first", "last", "interleaved", "other project"];

describe("the staleness check under a shared match budget (today's contract)", () => {
  for (const arrangement of ARRANGEMENTS) {
    it.each(COUNTS)(
      `${arrangement}: with %i large rows every row has a result or is unchecked`,
      (big) => {
        const fixture = seeded(big, arrangement);

        const list = counted(() => webList(fixture));
        for (const [id, state] of list.value) {
          if (fixture.normals.has(id)) expect(["stale", "unchecked"], id).toContain(state);
          else expect(["not stale", "unchecked"], id).toContain(state);
        }
        const listUnchecked = [...list.value.values()].filter((state) => state === "unchecked").length;
        const listAgain = counted(() => webList(fixture));
        expect(listAgain.value).toEqual(list.value);
        // An answer with an unchecked row is computed again; a complete one is remembered.
        expect(listAgain.computed).toBe(listUnchecked > 0);

        const doubt = counted(() => inDoubt(fixture, fixture.projectId));
        const staleNormals = doubt.value.stale.filter((id) => fixture.normals.has(id)).length;
        expect(doubt.value.stale.every((id) => fixture.normals.has(id))).toBe(true);
        expect(NORMAL - staleNormals).toBeLessThanOrEqual(doubt.value.unchecked);
        const doubtAgain = counted(() => inDoubt(fixture, fixture.projectId));
        expect(doubtAgain.value).toEqual(doubt.value);
        expect(doubtAgain.computed).toBe(doubt.value.unchecked > 0);

        // Attention across projects reads one in-doubt list over every tracked project, with one budget.
        const everywhere = counted(() => inDoubt(fixture, undefined)).value;
        const everywhereNormals = everywhere.stale.filter((id) => fixture.normals.has(id)).length;
        expect(NORMAL - everywhereNormals).toBeLessThanOrEqual(everywhere.unchecked);

        const review = counted(() => agentReview(fixture, `${arrangement}-${big}-1`)).value;
        const reviewedNormals = review.knowledge.filter((id) => fixture.normals.has(id)).length;
        expect(NORMAL - reviewedNormals).toBeLessThanOrEqual(review.unchecked);
        expect(review.unchecked).toBe(doubt.value.unchecked);
        expect(agentReview(fixture, `${arrangement}-${big}-2`)).toEqual(review);

        // The 40 ordinary rows alone cost a fixed number of units (fixed root), so more work for the same answer shows.
        // The in-doubt list reads the same rows' answers from the list just read, so it matches nothing again.
        if (big === 0) {
          normalOnlyUnits ??= list.units;
          expect([list.units, doubt.units]).toEqual([normalOnlyUnits, 0]);
        }
        if (big === 0 || arrangement === "other project") {
          expect(listUnchecked).toBe(0);
          expect(staleNormals).toBe(NORMAL);
          expect(reviewedNormals).toBe(NORMAL);
        }
        if (process.env.WI_L2_OUT)
          console.log(
            JSON.stringify({
              arrangement,
              big,
              units: { web: list.units, inDoubt: doubt.units },
              web: {
                normalUnchecked: [...fixture.normals].filter((id) => list.value.get(id) === "unchecked").length,
                bigUnchecked: [...fixture.bigs].filter((id) => list.value.get(id) === "unchecked").length,
              },
              inDoubt: { staleNormals, unchecked: doubt.value.unchecked },
              inDoubtEverywhere: { staleNormals: everywhereNormals, unchecked: everywhere.unchecked },
              review: { normals: reviewedNormals, unchecked: review.unchecked },
            }),
          );
      },
      120_000,
    );
  }
});
