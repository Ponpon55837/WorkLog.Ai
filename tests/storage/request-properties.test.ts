// Random work on the five kinds of request and on Knowledge on two computers, then two rounds of a file each way:
// what must hold whatever the order was.
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { canonicalizeProjectRoot } from "../../packages/project-policy/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { IMPORT_PATHS, importInputThrough, type ImportPath } from "../helpers/import-paths.js";
import { shareRequests } from "../helpers/shared-request.js";
import { everyProject } from "../helpers/every-project.js";
import { asRead } from "../helpers/submit-as-read.js";
import { importChoosing } from "../helpers/import-choices.js";
import { setProjectRoot } from "../helpers/project-rows.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const SEEDS = [1, 2, 3, 4, 5, 6];
const STEPS = 70;
const REQUESTS = ["agent_review_requests", "outstanding_cleanup_requests", "knowledge_candidate_requests"] as const;
/** The statuses that keep a scope from another request, of the tables that allow one a scope. */
const OPEN: Partial<Record<(typeof REQUESTS)[number], string[]>> = {
  agent_review_requests: ["pending", "processing", "failed"],
  outstanding_cleanup_requests: ["pending", "awaiting_review"],
  knowledge_candidate_requests: ["pending", "processing", "failed"],
};

const undo: Array<() => void> = [];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 9));
});
afterEach(() => {
  vi.useRealTimers();
  for (const step of undo.splice(0).reverse()) step();
});

const tick = () => vi.setSystemTime(Date.now() + 60_000);

function open() {
  const parent = makeTemporaryDirectory("wi-request-properties-");
  undo.push(() => rmSync(parent, { recursive: true, force: true }));
  const root = join(parent, "p");
  mkdirSync(root);
  const store = new WorkIntelligenceStore(":memory:");
  undo.push(() => store.close());
  return { store, db: (store as unknown as { db: DatabaseSync }).db, root, projectId: "" };
}

type Machine = ReturnType<typeof open>;

const rows = (m: Machine, sql: string) =>
  m.db
    .prepare(sql)
    .all()
    .map((row) => ({ ...row }) as Record<string, string | number | null>);

/** One file from `from` into `to`; the preview must name exactly what the import then writes. */
function bring(to: Machine, from: Machine, path: ImportPath) {
  tick();
  const bundle = structuredClone(from.store.exportProjectData(everyProject(from.store)));
  const move = { from: canonicalizeProjectRoot(from.root), to: canonicalizeProjectRoot(to.root) };
  const input = () => importInputThrough(path, bundle, { remap: [move], strategy: "newer-wins" });
  const preview = to.store.previewProjectDataImport(input());
  const result = importChoosing(to.store, input());
  expect([result.additions, result.updates, result.conflicts]).toEqual([
    preview.additions,
    preview.updates,
    preview.conflicts,
  ]);
  to.store.updateProject(to.projectId, { status: "tracked" });
  return { bundle, input };
}

function world(seed: number, path: ImportPath) {
  let state = seed;
  const random = (below: number) => (state = (state * 48271) % 2147483647) % below;
  let keys = 0;
  const key = () => `k-${seed}-${(keys += 1)}`;

  function session(m: Machine) {
    const id = key();
    m.store.finalizeSession({
      projectRoot: m.root,
      idempotencyKey: id,
      title: id,
      summary: "Fictional summary.",
      changedFiles: ["src/a.ts"],
      ...(random(2) ? { verification: { status: "passed" as const } } : {}),
      workSummary: {
        outcomes: ["Fictional outcome."],
        scope: [],
        verification: [],
        decisions: [{ text: `Choice ${id}.`, origin: "agent_autonomous" }],
        nextSteps: [`Step ${id}.`],
      },
    });
  }

  const a = open();
  a.projectId = a.store.addProject("Properties", a.root).id;
  a.store.updateProject(a.projectId, { status: "tracked" });
  session(a);
  session(a);
  const b = open();
  b.projectId = a.projectId;
  bring(b, a, path);
  setProjectRoot(b.db, b.root);

  const pick = (m: Machine, sql: string) => {
    const found = rows(m, sql);
    return found.length ? String(found[random(found.length)]!.id) : undefined;
  };

  const steps: Array<(m: Machine, other: Machine) => void> = [
    (m) => session(m),
    (m) => void m.store.requestAgentReview({ projectRoot: m.root, idempotencyKey: key() }),
    (m) => void m.store.createOutstandingCleanupRequest({ projectId: m.projectId, idempotencyKey: key() }),
    (m) => void m.store.requestKnowledgeCandidates(m.root),
    // Judge one item of a review.
    (m) => {
      const requestId = pick(m, "SELECT id FROM agent_review_requests WHERE status IN ('pending', 'processing')");
      if (!requestId) return;
      const context = m.store.getAgentReviewContext({ requestId });
      if (context.outcome !== "agent_review_context" || context.items.length === 0) return;
      const item = context.items[random(context.items.length)]!;
      m.store.submitAgentReviewVerdicts(
        asRead(m.store, {
          requestId,
          idempotencyKey: key(),
          verdicts: [{ itemKind: "decision", itemId: item.id, verdict: "confirm", reason: "Fictional." }],
        }),
      );
    },
    // Examine one item of a cleanup.
    (m) => {
      const requestId = pick(m, "SELECT id FROM outstanding_cleanup_requests WHERE status = 'pending'");
      if (!requestId) return;
      const context = m.store.getOutstandingCleanupContext({ requestId });
      if (context.outcome !== "outstanding_cleanup_context" || context.items.length === 0) return;
      const item = context.items[random(context.items.length)]!;
      m.store.submitOutstandingCleanupProposals({
        requestId,
        idempotencyKey: key(),
        examinedItemIds: [item.id],
        proposals: [],
      });
    },
    // Answer a candidate request.
    (m) => {
      const requestId = pick(
        m,
        "SELECT id FROM knowledge_candidate_requests WHERE status IN ('pending', 'processing')",
      );
      if (!requestId) return;
      const context = m.store.getKnowledgeCandidateContext({ requestId });
      if (context.outcome !== "knowledge_candidate_context" || context.sessions.length === 0) return;
      const text = key();
      m.store.submitKnowledgeCandidates({
        requestId,
        candidates: [
          { sourceSessionId: context.sessions[0]!.id, kind: "gotcha", title: text, body: text, rationale: text },
        ],
      });
    },
    (m) => {
      const id = pick(m, "SELECT id FROM agent_review_requests");
      if (id) m.store.cancelAgentReviewRequest(id);
    },
    (m) => {
      const id = pick(m, "SELECT id FROM outstanding_cleanup_requests");
      if (id) m.store.cancelOutstandingCleanupRequest(id);
    },
    // Both computers come to hold the same open requests, as a database from before this change can.
    (m, other) => {
      for (const table of REQUESTS) {
        for (const request of rows(m, `SELECT * FROM ${table} WHERE status IN ('pending', 'processing')`)) {
          const scope = `project_id = '${request.project_id}'`;
          const taken = rows(
            other,
            `SELECT id FROM ${table} WHERE ${scope} AND status IN ('pending', 'processing', 'failed', 'awaiting_review')`,
          );
          if (taken.length === 0 && rows(other, `SELECT id FROM ${table} WHERE id = '${request.id}'`).length === 0) {
            try {
              shareRequests(m.db, other.db, table);
            } catch {
              // A row whose Sessions the other computer lacks, or that would double a scope, stays where it is.
            }
          }
        }
      }
    },
    // A new item, perhaps replacing an active one.
    (m) => {
      const previous = random(2) ? pick(m, "SELECT id FROM knowledge WHERE status = 'active'") : undefined;
      const text = key();
      m.store.recordKnowledge(
        {
          projectRoot: m.root,
          idempotencyKey: text,
          kind: "gotcha",
          title: text,
          body: text,
          ...(previous ? { supersedesId: previous } : {}),
        },
        "agent",
      );
    },
    // An item archived by hand, or restored.
    (m) => {
      const knowledgeId = pick(m, "SELECT id FROM knowledge");
      if (!knowledgeId) return;
      m.store.updateKnowledge({ projectRoot: m.root, knowledgeId, status: random(2) ? "active" : "archived" }, "agent");
    },
    (m, other) => void bring(other, m, path),
    (m, other) => void bring(other, m, path),
    (m, other) => void bring(other, m, path),
  ];

  for (let step = 0; step < STEPS; step += 1) {
    tick();
    const [m, other] = random(2) ? [a, b] : [b, a];
    steps[random(steps.length)]!(m, other);
  }
  return { a, b };
}

function openScopes(m: Machine): string[] {
  return Object.entries(OPEN).flatMap(([table, statuses]) =>
    rows(
      m,
      `SELECT project_id, COUNT(*) AS n FROM ${table} WHERE status IN ('${statuses.join("', '")}')
       GROUP BY project_id HAVING n > 1`,
    ).map((row) => `${table} ${row.project_id}`),
  );
}

/** Pairs of active items of which one replaces the other, directly or through earlier versions. */
const activeChains = (m: Machine) =>
  rows(
    m,
    `WITH RECURSIVE behind(head, id) AS (
       SELECT id, supersedes_id FROM knowledge WHERE status = 'active'
       UNION SELECT b.head, k.supersedes_id FROM behind b JOIN knowledge k ON k.id = b.id)
     SELECT b.head, b.id FROM behind b JOIN knowledge k ON k.id = b.id WHERE k.status = 'active' AND b.head <> b.id`,
  );

/** The finished requests of one computer, without what each computer has for itself: the key and a count. */
const finished = (m: Machine) =>
  new Map(
    REQUESTS.flatMap((table) =>
      rows(m, `SELECT * FROM ${table} WHERE status IN ('completed', 'cancelled')`).map((row) => {
        const { walk_seq: _walk, idempotency_key: _key, candidate_count: _count, ...stored } = row;
        return [`${table} ${row.id}`, stored] as const;
      }),
    ),
  );

describe.each(IMPORT_PATHS)("two computers after random work (%s)", (path) => {
  it.each(SEEDS)("seed %i", (seed) => {
    const { a, b } = world(seed, path);
    for (let round = 0; round < 2; round += 1) {
      bring(a, b, path);
      bring(b, a, path);
    }

    for (const m of [a, b]) {
      expect(openScopes(m)).toEqual([]);
      expect(activeChains(m)).toEqual([]);
    }
    // A finished request is on both computers, and the same there.
    const [ours, theirs] = [finished(a), finished(b)];
    for (const [id, row] of ours) expect(theirs.get(id), id).toEqual(row);
    for (const id of theirs.keys()) expect(ours.has(id), id).toBe(true);
    // The same file a second time writes nothing.
    for (const [to, from] of [
      [a, b],
      [b, a],
    ] as const) {
      const { input } = bring(to, from, path);
      expect(to.store.importProjectData(input()).changed).toBe(false);
    }
  });
});
