// Random histories of two computers: whatever a void changes is what its impact said just before. What changed is
// told by the public lists read before and after, and for the closed items also by a second reading of the raw events.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import type { KnowledgeCandidate, KnowledgeReview, ShownOutstandingItem } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { importChoosing } from "../helpers/import-choices.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";
import { mulberry32 } from "../helpers/graph-world.js";
import { idsFrom } from "../helpers/seeded-ids.js";

// What a history reaches hangs on the order of its IDs, so they come from its seed as well.
vi.mock("node:crypto", async (original) => (await import("../helpers/seeded-ids.js")).seededIds(await original()));

/** `VOID_HISTORIES=200` runs more than these, and prints what they reached. */
const HISTORIES = Number(process.env.VOID_HISTORIES ?? 40);
const STEPS = 16;
const START = Date.UTC(2026, 0, 5, 9);
const HOUR = 3_600_000;

interface Computer {
  store: WorkIntelligenceStore;
  projectId: string;
  projectRoot: string;
}

let directory = "";
let stores: WorkIntelligenceStore[] = [];
let writes = 0;
/** How often each thing a void changes was seen to change, so that the histories are seen to reach it. */
const seen = { voids: 0, pending: 0, applied: 0, hanging: 0, candidates: 0, knowledge: 0, replaced: 0, imports: 0 };

beforeAll(() => {
  directory = makeTemporaryDirectory("void-impact-random-");
  idsFrom(mulberry32(0));
  stores = [0, 1].map((index) => new WorkIntelligenceStore(join(directory, `${index}.db`)));
}, 60_000);

afterAll(() => {
  for (const store of stores) store.close();
  rmSync(directory, { recursive: true, force: true });
});

function random(seed: number): (below: number) => number {
  let state = seed + 1;
  return (below) => {
    state = Math.imul(state ^ (state >>> 15), 0x2c1b3c6d);
    state = Math.imul(state ^ (state >>> 12), 0x297a2d39) ^ 0x9e3779b9;
    return ((state ^ (state >>> 15)) >>> 0) % below;
  };
}

function itemsOf({ store, projectId }: Computer): ShownOutstandingItem[] {
  const listed = store.listOutstandingItems({ projectId, pageSize: 100 });
  if (listed.outcome !== "outstanding_items") throw new Error(listed.outcome);
  expect(listed.items).toHaveLength(listed.pageInfo.total);
  return listed.items;
}

function candidatesOf({ store, projectRoot }: Computer): KnowledgeCandidate[] {
  const listed = store.listKnowledgeCandidates({ projectRoot, limit: 100 });
  if (listed.outcome !== "knowledge_candidates") throw new Error(listed.outcome);
  expect(listed.items.length).toBe(listed.total);
  return listed.items;
}

/** The active Knowledge by its id: whether its source is voided, and the rule its review says it replaced. */
function knowledgeOf({ store, projectId }: Computer) {
  const listed = store.searchKnowledge({ projectId, limit: 100 });
  if (listed.outcome !== "knowledge") throw new Error(listed.outcome);
  return new Map(
    listed.items.map(({ id, sourceState, review }) => [
      id,
      { voided: sourceState === "voided", review: review as KnowledgeReview | undefined },
    ]),
  );
}

function sessionsOf({
  store,
  projectId,
}: Pick<Computer, "store" | "projectId">): Array<{ id: string; voided: boolean }> {
  const rows = store.databaseHandle
    .prepare("SELECT id, voided_at IS NOT NULL AS voided FROM sessions WHERE project_id = ? ORDER BY completed_at, id")
    .all(projectId) as Array<{ id: string; voided: number }>;
  return rows.map(({ id, voided }) => ({ id, voided: voided === 1 }));
}

interface Closing {
  item: string;
  source: string;
  kind: "applied" | "hanging";
  stands: boolean;
}

/** What each closed item rests on, event by event, from the raw rows. */
function closingsOf({ store, projectId }: Computer): Closing[] {
  const rows = (sql: string, id: string) => store.databaseHandle.prepare(sql).all(id) as Array<Record<string, string>>;
  const standing = new Set(sessionsOf({ store, projectId }).flatMap(({ id, voided }) => (voided ? [] : [id])));
  return rows("SELECT * FROM outstanding_items WHERE project_id = ? AND status <> 'pending'", projectId).flatMap(
    (item) => {
      const events = rows("SELECT * FROM outstanding_item_events WHERE item_id = ?", item.id!).filter(
        (event) => event.to_status === item.status && event.created_at! <= item.updated_at!,
      );
      const newest = events
        .map((event) => event.created_at!)
        .sort()
        .at(-1);
      return events
        .filter((event) => event.created_at === newest && event.source === "agent")
        .map((event): Closing => {
          const base = { item: item.id!, source: item.source_session_id! };
          if (event.actor_session_id) return { ...base, kind: "applied", stands: standing.has(event.actor_session_id) };
          const verdict = event.cleanup_proposal_id!;
          const cited = rows(
            "SELECT session_id FROM outstanding_cleanup_proposal_evidence WHERE proposal_id = ?",
            verdict,
          );
          const [proposal] = rows("SELECT evidence_count FROM outstanding_cleanup_proposals WHERE id = ?", verdict);
          const stands = cited.filter(({ session_id }) => standing.has(session_id!)).length;
          return { ...base, kind: "hanging", stands: stands === Number(proposal!.evidence_count) };
        });
    },
  );
}

/** The Sessions that closed an item, or are evidence of a verdict. */
function closersOf({ store, projectId }: Computer): Set<string> {
  const rows = store.databaseHandle
    .prepare(
      `SELECT e.actor_session_id AS actor, p.session_id AS piece FROM outstanding_items i
       JOIN outstanding_item_events e ON e.item_id = i.id AND e.to_status <> 'pending'
       LEFT JOIN outstanding_cleanup_proposal_evidence p ON p.proposal_id = e.cleanup_proposal_id
       WHERE i.project_id = ?`,
    )
    .all(projectId);
  return new Set(rows.flatMap(({ actor, piece }) => [actor, piece].filter((id) => typeof id === "string")));
}

/** Everything a void could change, as it reads now. */
function read(computer: Computer) {
  const items = itemsOf(computer);
  return {
    items: new Map(items.map((item) => [item.id, item])),
    closings: closingsOf(computer),
    candidates: candidatesOf(computer).length,
    knowledge: knowledgeOf(computer),
  };
}

/** Voids `sessionId` and holds its impact, read before, against what the lists say changed. */
function voidAndCompare(computer: Computer, sessionId: string, label: string): void {
  const impact = computer.store.getSessionVoidImpact(sessionId);
  if (impact.outcome !== "session_void_impact") throw new Error(impact.outcome);
  const before = read(computer);
  const own = [...before.items.values()].filter(
    ({ sourceSessionId, status }) => sourceSessionId === sessionId && status === "pending",
  );
  const receipt = computer.store.setSessionVoid({ sessionId, voided: true, reason: "Fictional." });
  const after = read(computer);

  const fell = after.closings.filter(
    (now, index) => !now.stands && before.closings[index]!.stands && now.source !== sessionId,
  );
  const closed = new Set(fell.map(({ item }) => item));
  // An item two Sessions closed in one instant says that instead; each other one says it now, and did not before.
  for (const [id, item] of after.items) {
    if (item.closingDoubt === "several" || item.sourceSessionId === sessionId) continue;
    const newly = item.closingDoubt === "voided" && before.items.get(id)!.closingDoubt !== "voided";
    expect(newly, `${label}: ${id}`).toBe(closed.has(id));
  }
  const marked = [...after.knowledge].filter(([id, { voided }]) => voided && !before.knowledge.get(id)!.voided);
  const replaced = marked.flatMap(([id, { review }]) =>
    review?.reason === "source_voided" && review.replaced ? [[id, review.replaced] as const] : [],
  );

  expect(impact.outstandingItems, label).toEqual({ pending: own.length, closed: closed.size });
  expect(receipt, label).toMatchObject({ outstandingItems: impact.outstandingItems });
  expect(impact.candidates, label).toBe(before.candidates - after.candidates);
  expect(impact.knowledge.total, label).toBe(marked.length);
  expect(impact.knowledge.items.map(({ id }) => id).sort(), label).toEqual(marked.map(([id]) => id).sort());
  const said = new Map(impact.knowledge.items.map((item) => [item.id, item.replaced]));
  for (const [id, rule] of replaced) expect(said.get(id), `${label}: ${id}`).toEqual(rule);

  seen.voids += 1;
  seen.pending += own.length;
  seen.applied += fell.filter(({ kind }) => kind === "applied").length;
  seen.hanging += fell.filter(({ kind }) => kind === "hanging").length;
  seen.candidates += impact.candidates;
  seen.knowledge += marked.length;
  seen.replaced += replaced.length;
}

/** One history: two computers of one project that write on their own and take each other's files. */
function history(seed: number): void {
  const below = random(seed);
  idsFrom(mulberry32(seed));
  const pick = <T>(list: readonly T[]): T | undefined => list[below(list.length)];
  const root = join(directory, `root-${seed}`);
  mkdirSync(root);
  const [here, there] = stores as [WorkIntelligenceStore, WorkIntelligenceStore];
  const projectId = here.addProject(`Fictional ${seed}`, root).id;
  here.updateProject(projectId, { status: "tracked" });
  const computers = [here, there].map((store): Computer => ({ store, projectId, projectRoot: root }));

  const finalize = ({ store }: Computer) => {
    const write = (writes += 1);
    const saved = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: `write-${write}`,
      title: `Session ${write}`,
      summary: "Fictional work.",
      completedAt: new Date(START + write * HOUR).toISOString(),
      changedFiles: [],
      verification: { status: "passed" },
      workSummary: {
        outcomes: [],
        scope: [],
        verification: [],
        decisions: [`Fictional decision ${write}.`],
        nextSteps: Array.from({ length: below(3) }, (_, index) => `Fictional step ${write}.${index}`),
      },
    } as never);
    if (saved.outcome !== "finalized") throw new Error(JSON.stringify(saved));
    return saved.session.id;
  };
  const pending = (computer: Computer) => itemsOf(computer).filter(({ status }) => status === "pending");
  const standing = (computer: Computer) => sessionsOf(computer).flatMap(({ id, voided }) => (voided ? [] : [id]));

  const exchange = (to: Computer, from: Computer) => {
    const bundle = from.store.exportProjectData({ projectIds: [projectId] });
    const { planDigest } = to.store.previewProjectDataImport({ bundle, strategy: "newer-wins" });
    const input = { bundle, strategy: "newer-wins" as const, expectedPlanDigest: planDigest };
    importChoosing(to.store, input, "newer");
    to.store.updateProject(projectId, { status: "tracked" });
    seen.imports += 1;
  };

  const steps: Array<(computer: Computer) => void> = [
    (computer) => void finalize(computer),
    // A Session that closes what others left.
    (computer) => {
      const sessionId = finalize(computer);
      const left = pending(computer).filter(({ sourceSessionId }) => sourceSessionId !== sessionId);
      const chosen = left.filter(() => below(2) === 0).map(({ id }) => id);
      if (chosen.length > 0) computer.store.resolveOutstandingItems({ sessionId, resolvedOutstandingItemIds: chosen });
    },
    // A cleanup review that closes some items on one, two or three Sessions.
    (computer) => {
      const evidence = Array.from({ length: 1 + below(2) }, () => finalize(computer));
      const items = pending(computer).filter(({ sourceSessionId }) => !evidence.includes(sourceSessionId));
      const key = `review-${(writes += 1)}`;
      const made = computer.store.createOutstandingCleanupRequest({ projectId, idempotencyKey: key });
      if (made.outcome !== "outstanding_cleanup_request_created" || items.length === 0) return;
      const chosen = items.slice(0, 1 + below(3));
      computer.store.submitOutstandingCleanupProposals({
        requestId: made.request.id,
        idempotencyKey: `${key}-verdicts`,
        examinedItemIds: chosen.map(({ id }) => id),
        proposals: chosen.map(({ id }) => ({
          itemId: id,
          status: pick(["completed", "not_needed", "acknowledged"] as const)!,
          reason: "Checked.",
          evidenceSessionIds: evidence,
        })),
      });
    },
    // Knowledge candidates of some Sessions.
    (computer) => {
      const requested = computer.store.requestKnowledgeCandidates(root);
      if (requested.outcome !== "knowledge_candidate_request") return;
      const sources = standing(computer).slice(-2);
      computer.store.submitKnowledgeCandidates({
        requestId: requested.request.id,
        candidates: sources.map((sourceSessionId) => {
          const title = `Fictional rule ${(writes += 1)}`;
          return { sourceSessionId, kind: "gotcha" as const, title, body: `${title} body.`, rationale: "Reusable." };
        }),
      });
    },
    (computer) => {
      const candidate = pick(candidatesOf(computer));
      if (!candidate) return;
      const decision = below(3) > 0 ? "accept" : "reject";
      computer.store.decideKnowledgeCandidate({ candidateId: candidate.id, decision });
    },
    // Knowledge that replaces another.
    (computer) => {
      const supersedesId = pick([...knowledgeOf(computer).keys()]);
      const sessionId = pick(standing(computer)) ?? finalize(computer);
      const title = `Fictional rule ${(writes += 1)}`;
      computer.store.recordKnowledge(
        {
          projectRoot: root,
          idempotencyKey: title,
          kind: "gotcha",
          title,
          body: `${title} body.`,
          sessionId,
          ...(supersedesId ? { supersedesId } : {}),
        },
        "user",
      );
    },
    (computer) => {
      const closed = pick(itemsOf(computer).filter(({ status }) => status !== "pending"));
      if (closed) computer.store.updateOutstandingItemStatus(closed.id, "pending", "web");
    },
    (computer) => {
      const voided = pick(sessionsOf(computer).filter((session) => session.voided));
      if (voided) computer.store.setSessionVoid({ sessionId: voided.id, voided: false });
    },
    (computer) =>
      exchange(
        computer,
        computers.find((other) => other !== computer)!,
      ),
  ];
  const voidOne = (computer: Computer, label: string) => {
    // Half the time one that closed something, so that a verdict loses its evidence piece by piece.
    const left = standing(computer);
    const closers = below(2) === 0 ? [...closersOf(computer)].filter((id) => left.includes(id)) : [];
    const sessionId = pick(closers) ?? pick(left);
    if (sessionId) voidAndCompare(computer, sessionId, label);
  };

  finalize(computers[0]!);
  exchange(computers[1]!, computers[0]!);
  for (let step = 1; step <= STEPS; step += 1) {
    const computer = pick(computers)!;
    pick(steps)!(computer);
    if (step % 3 === 0) voidOne(computer, `history ${seed} step ${step}`);
  }
}

describe("what the impact of a void says and what the void changes", () => {
  it(`are the same over ${HISTORIES} random histories`, { timeout: 30_000 + HISTORIES * 2_000 }, () => {
    for (let seed = 1; seed <= HISTORIES; seed += 1) history(seed);
    if (process.env.VOID_HISTORIES) process.stderr.write(`${JSON.stringify(seen)}\n`);
    expect(Math.min(...Object.values(seen))).toBeGreaterThan(0);
  });
});
