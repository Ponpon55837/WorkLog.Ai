import type { DatabaseSync } from "node:sqlite";
import { describe, expect, it, vi } from "vitest";
import {
  findKnowledgeCandidateOverlaps,
  KNOWLEDGE_OVERLAP_THRESHOLD,
  overlapScanOf,
  overlapScansOf,
  type OverlapCandidate,
  type OverlapScope,
} from "../../packages/storage/src/knowledge-candidate-overlap.js";
import { tokenize } from "../../packages/storage/src/search-text.js";
import { copyRows, fixture, seedKnowledge, type Fixture } from "../helpers/repro-fixture.js";

interface StoredRecord {
  type: "knowledge" | "candidate";
  id: string;
  title: string;
  body: string;
  status: string;
}

const WORLDS = 80;
const COMPLETE = { state: "complete" };

/** Mulberry32: the same worlds on every run. */
function random(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (state + 0x6d2b79f5) >>> 0;
    let mixed = Math.imul(state ^ (state >>> 15), state | 1);
    mixed ^= mixed + Math.imul(mixed ^ (mixed >>> 7), mixed | 61);
    return Math.floor((((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296) * below);
  };
}

function overlapOf(left: Set<string>, right: Set<string>): number {
  const smaller = Math.min(left.size, right.size);
  return smaller === 0 ? 0 : [...left].filter((token) => right.has(token)).length / smaller;
}

function tokensOf({ title, body }: OverlapCandidate) {
  return { title: new Set(tokenize(title)), text: new Set([...tokenize(title), ...tokenize(body.slice(0, 4_000))]) };
}

/** The definition: every record in scope against every candidate, one pair at a time, from whole-table reads. */
function readAll(db: DatabaseSync, scope: OverlapScope, candidates: readonly OverlapCandidate[]) {
  const knowledge = db
    .prepare(
      `SELECT 'knowledge' AS type, id, title, body, status FROM knowledge
       WHERE project_id = ? AND status IN ('active', 'archived') AND created_at <= ?
         AND id NOT IN (SELECT knowledge_id FROM knowledge_candidates WHERE request_id = ? AND knowledge_id IS NOT NULL)`,
    )
    .all(scope.projectId, scope.createdAtOrBefore, scope.requestId) as unknown as StoredRecord[];
  const proposed = db
    .prepare(
      `SELECT 'candidate' AS type, id, title, body, status FROM knowledge_candidates
       WHERE project_id = ? AND status IN ('proposed', 'rejected') AND created_at <= ? AND request_id <> ?`,
    )
    .all(scope.projectId, scope.createdAtOrBefore, scope.requestId) as unknown as StoredRecord[];
  const records = [...knowledge, ...proposed].map((record) => ({ record, tokens: tokensOf(record) }));
  return candidates.map((candidate) => {
    const own = tokensOf(candidate);
    return records
      .map(({ record, tokens }) => ({
        record,
        score: 0.5 * overlapOf(own.title, tokens.title) + 0.5 * overlapOf(own.text, tokens.text),
      }))
      .filter(({ score }) => score >= KNOWLEDGE_OVERLAP_THRESHOLD)
      .sort((left, right) => right.score - left.score || left.record.id.localeCompare(right.record.id))
      .slice(0, 3)
      .map(({ record, score }) => ({
        type: record.type,
        id: record.id,
        status: record.status,
        score: Math.round(score * 100) / 100,
      }));
  });
}

/** One stored Knowledge to copy the worlds' records from. */
function knowledgeTemplate(f: Fixture): Record<string, unknown> {
  const { owner } = seedKnowledge(f, 0, false);
  return f.db.prepare("SELECT * FROM knowledge WHERE project_id = ?").get(owner.id) as Record<string, unknown>;
}

/** Records of every status, some beyond the scope by project, stamp, status or request, some without a word, some long. */
function seedWorld(
  f: Fixture,
  template: Record<string, unknown>,
  seed: number,
): { scope: OverlapScope; candidates: OverlapCandidate[] } {
  const next = random(seed);
  const words = Array.from({ length: 60 }, (_, index) => (index % 4 === 3 ? `詞彙${index}號` : `word${index}`));
  const text = (count: number) => Array.from({ length: count }, () => words[next(words.length)]!).join(" ");
  const body = () => [text(1 + next(25)), text(1 + next(25)), "…", `${"filler ".repeat(560)}${text(40)}`][next(4)]!;
  const title = () => (next(20) === 0 ? "!!!" : text(1 + next(5)));
  const owner = f.project(`world-${seed}`);
  const other = f.project(`beside-${seed}`);
  const addKnowledge = copyRows(f.db, "knowledge", template);
  const addCandidate = f.db.prepare(
    `INSERT INTO knowledge_candidates
       (id, request_id, project_id, session_id, kind, title, body, rationale, status, created_at, knowledge_id)
     VALUES (?, ?, ?, ?, 'gotcha', ?, ?, 'r', ?, ?, ?)`,
  );
  f.db.exec("PRAGMA foreign_keys = OFF");
  f.db.exec("BEGIN");
  const total = 20 + next(100);
  for (let index = 0; index < total; index += 1) {
    const stamp = new Date(Date.UTC(2020, 0, 1) + next(100) * 60_000).toISOString();
    const row = { title: title(), body: body(), project: next(12) === 0 ? other.id : owner.id };
    if (next(3) > 0) {
      const status = ["active", "active", "archived"][next(3)]!;
      const id = `k-${seed}-${index}`;
      addKnowledge({
        ...row,
        project: undefined,
        id,
        idempotency_key: id,
        status,
        project_id: row.project,
        created_at: stamp,
        updated_at: stamp,
      });
    }
    if (next(3) === 0) {
      const status = ["proposed", "rejected", "accepted"][next(3)]!;
      const request = next(8) === 0 ? "own-request" : "earlier-request";
      const knowledge = status === "accepted" ? `k-${seed}-${index}` : null;
      addCandidate.run(
        `c-${seed}-${index}`,
        request,
        row.project,
        template.session_id as string,
        row.title,
        row.body,
        status,
        stamp,
        knowledge,
      );
    }
  }
  f.db.exec("COMMIT");
  const stored = f.db
    .prepare("SELECT title, body FROM knowledge WHERE project_id = ? ORDER BY id LIMIT 3")
    .all(owner.id) as unknown as OverlapCandidate[];
  return {
    scope: {
      projectId: owner.id,
      requestId: "own-request",
      createdAtOrBefore: new Date(Date.UTC(2020, 0, 1) + 90 * 60_000).toISOString(),
    },
    candidates: [
      ...stored,
      { title: title(), body: body() },
      { title: text(3), body: "" },
      { title: "!!!", body: "…" },
      { title: text(2), body: `${"filler ".repeat(560)}${text(40)}` },
    ],
  };
}

// The seed adds one template record next to `total`, so 1,000 seeds 1,001 Knowledge.
function submitDuplicateOfOldest(knowledgeCount: number) {
  const f = fixture();
  const { owner, oldest } = seedKnowledge(f, knowledgeCount - 1, true);
  const request = f.store.requestKnowledgeCandidates(owner.root);
  if (request.outcome !== "knowledge_candidate_request") throw new Error("No candidate request.");
  const input = {
    requestId: request.request.id,
    candidates: [
      {
        sourceSessionId: request.request.sourceSessionIds![0]!,
        kind: oldest.kind as never,
        title: oldest.title,
        body: oldest.body,
        rationale: "Duplicate probe.",
      },
    ],
  };
  const submitted = f.store.submitKnowledgeCandidates(input);
  if (submitted.outcome !== "knowledge_candidates_submitted") throw new Error("Candidates were not accepted.");
  return { f, owner, oldest, input, submitted };
}

describe("candidates.overlap (#659)", () => {
  it(`answers what comparing with every record in scope answers, in ${WORLDS} random worlds`, () => {
    const f = fixture();
    const template = knowledgeTemplate(f);
    let found = 0;
    for (let world = 0; world < WORLDS; world += 1) {
      const { scope, candidates } = seedWorld(f, template, 5_000 + world);
      const { overlaps, scan } = findKnowledgeCandidateOverlaps(f.db, scope, candidates);
      const whole = readAll(f.db, scope, candidates);
      expect(
        overlaps.map((list) => list.map(({ type, id, status, score }) => ({ type, id, status, score }))),
        `world ${world}`,
      ).toEqual(whole);
      expect(scan).toEqual(COMPLETE);
      found += whole.flat().length;
    }
    expect(found).toBeGreaterThan(WORLDS);
  });

  it("finds the oldest duplicate among 1,001 Knowledge, on submit, replay and review", () => {
    const { f, owner, oldest, input, submitted } = submitDuplicateOfOldest(1001);
    expect(submitted.candidates[0]?.overlaps?.map((overlap) => overlap.id)).toContain(oldest.id);
    expect(submitted.completeness).toEqual(COMPLETE);

    const replayed = f.store.submitKnowledgeCandidates(input);
    if (replayed.outcome !== "knowledge_candidates_submitted") throw new Error("The replay was not accepted.");
    expect(replayed.duplicate).toBe(true);
    expect(replayed.candidates).toEqual(submitted.candidates);
    expect(replayed.completeness).toEqual(COMPLETE);

    const review = f.store.requestAgentReview({ projectRoot: owner.root, idempotencyKey: "overlap-review" });
    if (review.outcome !== "agent_review_request") throw new Error(`No review request: ${review.outcome}`);
    const context = f.store.getAgentReviewContext({ requestId: review.request.id });
    if (context.outcome !== "agent_review_context") throw new Error(`No review context: ${context.outcome}`);
    const candidate = context.items.find((item) => item.itemKind === "candidate");
    expect(candidate?.overlaps.map((overlap) => overlap.id)).toContain(oldest.id);
    expect(context.completeness).toEqual(COMPLETE);
  });

  it("compares before it takes the write lock", () => {
    const { f, owner } = submitDuplicateOfOldest(3);
    f.finalize(owner, "later", { completedAt: "2026-02-01T00:00:00.000Z", files: ["src/later.ts"] });
    const request = f.store.requestKnowledgeCandidates(owner.root);
    if (request.outcome !== "knowledge_candidate_request") throw new Error("No candidate request.");
    const statements: string[] = [];
    const prepare = f.db.prepare.bind(f.db);
    const exec = f.db.exec.bind(f.db);
    vi.spyOn(f.db, "prepare").mockImplementation((sql) => (statements.push(sql), prepare(sql)));
    vi.spyOn(f.db, "exec").mockImplementation((sql) => (statements.push(sql), exec(sql)));
    f.store.submitKnowledgeCandidates({
      requestId: request.request.id,
      candidates: [
        {
          sourceSessionId: request.request.sourceSessionIds![0]!,
          kind: "gotcha",
          title: "T",
          body: "B",
          rationale: "R",
        },
      ],
    });
    const compared = statements.map((sql) => sql.includes("octet_length(k.body)")).lastIndexOf(true);
    const locked = statements.findIndex((sql) => /BEGIN IMMEDIATE/i.test(sql));
    expect(compared).toBeGreaterThanOrEqual(0);
    expect(locked).toBeGreaterThan(compared);
  });
});

describe("candidates.overlap in an Agent review (#659)", () => {
  it("reads the records once a page, whatever the number of decisions on it", () => {
    const f = fixture();
    const { owner, oldest } = seedKnowledge(f, 20, true);
    for (let index = 0; index < 9; index += 1) {
      const finalized = f.store.finalizeSession({
        projectRoot: owner.root,
        idempotencyKey: `decided-${index}`,
        title: `Decided ${index}`,
        summary: "Decided.",
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [{ text: index === 0 ? oldest.title : `Choice number ${index}`, origin: "agent_autonomous" }],
          verification: [],
          nextSteps: [],
        },
        changedFiles: [],
        verification: { status: "passed" },
      });
      if (finalized.outcome !== "finalized") throw new Error("Not finalized.");
    }
    const review = f.store.requestAgentReview({ projectRoot: owner.root, idempotencyKey: "once" });
    if (review.outcome !== "agent_review_request") throw new Error(`No review request: ${review.outcome}`);
    const prepare = f.db.prepare.bind(f.db);
    let comparisons = 0;
    vi.spyOn(f.db, "prepare").mockImplementation((sql) => {
      if (sql.includes("AS bytes FROM") && sql.includes("k.status = 'active'")) comparisons += 1;
      return prepare(sql);
    });
    const context = f.store.getAgentReviewContext({ requestId: review.request.id });
    if (context.outcome !== "agent_review_context") throw new Error(`No review context: ${context.outcome}`);
    const decisions = context.items.filter((item) => item.itemKind === "decision");
    expect(decisions).toHaveLength(9);
    expect(decisions.find((item) => item.text === oldest.title)?.overlaps.map(({ id }) => id)).toContain(oldest.id);
    expect(comparisons).toBe(1);
  });
});

describe("candidates.overlap work budget (#659)", () => {
  it("answers work_budget only once the records in scope are over it, and the replay's probe agrees", () => {
    const f = fixture();
    const { scope, candidates } = seedWorld(f, knowledgeTemplate(f), 77);
    const bytes = (
      f.db
        .prepare(
          `SELECT SUM(octet_length(title) + min(octet_length(body), 12000)) AS bytes FROM (
             SELECT title, body FROM knowledge WHERE project_id = ?1 AND created_at <= ?2
               AND id NOT IN (SELECT knowledge_id FROM knowledge_candidates WHERE request_id = ?3 AND knowledge_id IS NOT NULL)
             UNION ALL SELECT title, body FROM knowledge_candidates
             WHERE project_id = ?1 AND created_at <= ?2 AND request_id <> ?3 AND status IN ('proposed', 'rejected'))`,
        )
        .get(scope.projectId, scope.createdAtOrBefore, scope.requestId) as { bytes: number }
    ).bytes;
    expect(findKnowledgeCandidateOverlaps(f.db, scope, candidates, bytes).scan).toEqual(COMPLETE);
    expect(overlapScanOf(f.db, scope, bytes)).toEqual(COMPLETE);
    const cut = {
      state: "partial",
      reason: "work_budget",
      unresumable: { window: "candidates.overlap", examined: bytes - 1, limit: bytes - 1 },
    };
    expect(findKnowledgeCandidateOverlaps(f.db, scope, candidates, bytes - 1).scan).toEqual(cut);
    expect(overlapScanOf(f.db, scope, bytes - 1)).toEqual(cut);
    expect(overlapScansOf(f.db, [scope, scope])).toEqual([COMPLETE]);
  });

  it("is not reached by 10,000 records of the greatest size a write takes", () => {
    const f = fixture();
    const { owner } = seedKnowledge(f, 10_000, false);
    f.db.exec(
      "UPDATE knowledge SET title = replace(hex(zeroblob(300)), '00', '字'), body = replace(hex(zeroblob(4000)), '00', '字')",
    );
    const scope = { projectId: owner.id, requestId: "none", createdAtOrBefore: "9999" };
    expect(overlapScanOf(f.db, scope)).toEqual(COMPLETE);
  });
});
