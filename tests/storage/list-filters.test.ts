import { afterEach, describe, expect, it, vi } from "vitest";
import type { KnowledgeRecord, WorkSessionRecord } from "../../packages/core/src/index.js";
import type { KnowledgeRepository } from "../../packages/storage/src/knowledge-repository.js";
import { buildProjections } from "../helpers/build-projections.js";
import { at, fixture, type Fixture } from "../helpers/repro-fixture.js";
import { stalenessPending, withholdStaleness } from "../helpers/staleness-pending.js";
import { everyReminder } from "../helpers/attention-pages.js";

const HISTORIES = 200;
const FILTERS = ["passed", "partial", "failed", "in_progress", "not_run", "not_supplied"] as const;
const PATHS = ["src/a.ts", "src/b.ts", "src/c.ts"];

afterEach(() => {
  vi.useRealTimers();
});

/** A small deterministic generator, so a failure can be run again. */
function random(seed: number) {
  return (bound: number) => {
    seed = (seed * 48271) % 2147483647;
    return seed % bound;
  };
}

/** What a screen shows for the record, worked out here and not by the filter under test. */
function shown(session: WorkSessionRecord): (typeof FILTERS)[number] {
  const verification = session.verification;
  const status = FILTERS.find((each) => each === verification?.status) ?? "not_supplied";
  return status === "passed" && (verification?.gaps?.length ?? 0) > 0 ? "partial" : status;
}

function sessionHistory(f: Fixture, seed: number) {
  const next = random(seed);
  const owners = [f.project("alpha"), f.project("beta")];
  const count = 4 + next(10);
  for (let index = 0; index < count; index += 1) {
    const owner = owners[next(2)]!;
    const status = (["passed", "passed", "failed", "in_progress", "not_run", undefined] as const)[next(6)];
    const gaps = next(3) === 0 ? ["not checked on a phone"] : next(2) === 0 ? [] : undefined;
    const result = f.store.finalizeSession(
      {
        projectRoot: owner.root,
        idempotencyKey: `s-${index}`,
        title: `Session ${next(2) === 0 ? "orchard" : "harbor"} ${index}`,
        summary: "Fictional summary.",
        completedAt: at(next(3), next(2)),
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [],
        ...(status ? { verification: { status, ...(gaps ? { gaps } : {}) } } : {}),
      },
      { agentClient: next(3) === 0 ? "claude-code" : "codex" },
    );
    if (result.outcome !== "finalized") throw new Error("Expected finalize.");
    const id = result.session.id;
    if (next(7) === 0) f.db.prepare("UPDATE sessions SET voided_at = ? WHERE id = ?").run(at(9), id);
    // What an import or an older build can leave: unreadable text, or a status this build does not know.
    const junk = ["{", '{"status":"maybe"}', '{"gaps":["x"]}', "null"][next(24)];
    if (junk) f.db.prepare("UPDATE sessions SET verification_json = ? WHERE id = ?").run(junk, id);
  }
  return { next, owners };
}

function sessionPages(f: Fixture, filter: object) {
  const ids: string[] = [];
  let total: number;
  for (let page = 1; ; page += 1) {
    const result = f.store.listSessionsPage({ ...filter, page, pageSize: 3 });
    ids.push(...result.items.map((item) => item.id));
    total = result.pageInfo.total;
    if (!result.pageInfo.hasNext) return { ids, total };
  }
}

function sessionCursor(f: Fixture, filter: object) {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const result = f.store.listSessionsByCursor(filter, { cursor, limit: 3 });
    if (result.outcome !== "sessions") throw new Error(`Unexpected ${result.outcome}.`);
    ids.push(...result.items.map((item) => item.id));
    cursor = "nextCursor" in result.completeness ? result.completeness.nextCursor : undefined;
  } while (cursor);
  return ids;
}

describe("the Sessions list filtered by verification", () => {
  it(
    "is the unfiltered list's matching rows, in pages, by cursor and in previous and next",
    { timeout: 180_000 },
    () => {
      const seen = new Set<string>();
      for (let history = 0; history < HISTORIES; history += 1) {
        const f = fixture();
        const { next, owners } = sessionHistory(f, 1000 + history);
        const scope = {
          trackedOnly: true,
          ...(next(2) === 0 ? { projectId: owners[next(2)]!.id } : {}),
          ...(next(4) === 0 ? { agentClient: "codex" } : {}),
          ...(next(3) === 0 ? { voided: "include" as const } : {}),
          ...(next(4) === 0 ? { query: "orchard" } : {}),
        };
        const all = f.store.listSessionsPage({ ...scope, page: 1, pageSize: 100 }).items;
        for (const verification of FILTERS) {
          const where = `history ${history}, ${verification}`;
          const truth = all.filter((session) => shown(session) === verification).map((session) => session.id);
          const filter = { ...scope, verification };
          const unread = all.filter((session) => session.unreadable?.includes("verification")).length;
          // Those without any verification are listed with the unreadable ones, each marked itself.
          const leftOut =
            unread > 0 && verification !== "not_supplied" ? { unreadableSessions: { verification: unread } } : {};
          expect(sessionPages(f, filter), where).toEqual({ ids: truth, total: truth.length });
          expect(sessionCursor(f, filter), where).toEqual(truth);
          for (const session of all) {
            const index = truth.indexOf(session.id);
            expect(f.store.getAdjacentSessions({ ...filter, sessionId: session.id }), where).toEqual(
              index < 0
                ? { outcome: "not_found", ...leftOut }
                : {
                    outcome: "adjacent",
                    previousId: truth[index - 1] ?? null,
                    nextId: truth[index + 1] ?? null,
                    position: index + 1,
                    total: truth.length,
                    ...leftOut,
                  },
            );
          }
          if (truth.length > 0) seen.add(verification);
        }
      }
      expect([...seen].sort()).toEqual([...FILTERS].sort());
    },
  );

  it("binds a cursor to its verification", () => {
    const f = fixture();
    const owner = f.project("bound");
    for (let index = 0; index < 3; index += 1)
      f.finalize(owner, `bound-${index}`, { completedAt: at(1, index), files: [] });
    const first = f.store.listSessionsByCursor({ verification: "passed" }, { limit: 1 });
    if (first.outcome !== "sessions" || !("nextCursor" in first.completeness)) throw new Error("Expected a page.");
    const cursor = first.completeness.nextCursor;
    expect(f.store.listSessionsByCursor({ verification: "failed" }, { cursor }).outcome).toBe("invalid_cursor");
    expect(f.store.listSessionsByCursor({}, { cursor }).outcome).toBe("invalid_cursor");
  });
});

function knowledgeHistory(f: Fixture, seed: number) {
  const next = random(seed);
  const owners = [f.project("alpha"), f.project("beta")];
  const recorded: Array<{ id: string; owner: (typeof owners)[number] }> = [];
  let now = Date.UTC(2030, 0, 1);
  const tick = () => vi.setSystemTime((now += 60_000));
  tick();
  const steps = 6 + next(12);
  for (let step = 0; step < steps; step += 1) {
    tick();
    const owner = owners[next(2)]!;
    const mine = recorded.filter((each) => each.owner === owner);
    const target = mine.length > 0 ? mine[next(mine.length)]! : undefined;
    const action = next(8);
    if (action < 3 || !target) {
      const result = f.store.recordKnowledge(
        {
          projectRoot: owner.root,
          idempotencyKey: `k-${step}`,
          kind: next(2) === 0 ? "gotcha" : "decision",
          title: `${next(2) === 0 ? "orchard" : "harbor"} rule ${step}`,
          body: "Fictional body.",
          ...(next(3) === 0 ? {} : { appliesTo: [PATHS[next(3)]!] }),
        },
        "agent",
      );
      if (result.outcome !== "knowledge_recorded") throw new Error("Expected Knowledge.");
      recorded.push({ id: result.knowledge.id, owner });
    } else if (action < 6) {
      const feedback = next(3);
      f.store.finalizeSession({
        projectRoot: owner.root,
        idempotencyKey: `w-${step}`,
        title: `Work ${step}`,
        summary: "Fictional summary.",
        workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
        changedFiles: [PATHS[next(3)]!],
        verification: { status: "passed" },
        ...(feedback === 0 ? { appliedKnowledgeIds: [target.id] } : {}),
        ...(feedback === 1 ? { contradictedKnowledgeIds: [target.id] } : {}),
      });
    } else if (action === 6) {
      f.store.updateKnowledge(
        { projectRoot: target.owner.root, knowledgeId: target.id, status: next(2) === 0 ? "archived" : "active" },
        "user",
      );
    } else {
      // A withdrawn report no longer counts.
      f.db.prepare("UPDATE knowledge_feedback SET reversed_at = ? WHERE knowledge_id = ?").run(at(1), target.id);
    }
  }
  return { next, owners };
}

function knowledgePages(f: Fixture, filter: object) {
  const items: KnowledgeRecord[] = [];
  let total: number;
  for (let page = 1; ; page += 1) {
    const result = f.store.searchKnowledge({ ...filter, page, pageSize: 2 });
    if (result.outcome !== "knowledge") throw new Error("Expected Knowledge.");
    items.push(...result.items);
    total = result.pageInfo.total;
    if (!result.pageInfo.hasNext) return { ids: items.map((item) => item.id), total };
  }
}

/** The Agent's cursor read; REST pages by number, so no store method exposes it with these flags. */
function byCursor(f: Fixture): KnowledgeRepository {
  return (f.store as unknown as { knowledge: KnowledgeRepository }).knowledge;
}

function knowledgeCursor(f: Fixture, filter: object) {
  const ids: string[] = [];
  let cursor: string | undefined;
  do {
    const result = byCursor(f).searchByCursor({ ...filter, cursor, limit: 2 });
    if (result.outcome !== "knowledge") throw new Error(`Unexpected ${result.outcome}.`);
    ids.push(...result.items.map((item) => item.id));
    cursor = "nextCursor" in result.completeness ? result.completeness.nextCursor : undefined;
  } while (cursor);
  return ids;
}

/** The Knowledge of the attention list, which is what "possibly stale" means on screen. */
function inAttention(f: Fixture, projectId: string | undefined): Set<string> {
  return new Set(everyReminder(f.store, { kind: "knowledge", projectId }).map((item) => item.sourceId));
}

describe("the Knowledge list filtered by what needs attention", () => {
  it("is the unfiltered list's matching rows, in pages and by cursor", { timeout: 180_000 }, () => {
    const hits = { stale: 0, unreported: 0, both: 0 };
    for (let history = 0; history < HISTORIES; history += 1) {
      vi.useFakeTimers({ toFake: ["Date"] });
      const f = fixture();
      const { next, owners } = knowledgeHistory(f, 5000 + history);
      const projectId = next(2) === 0 ? owners[next(2)]!.id : undefined;
      const scope = {
        ...(projectId ? { projectId } : {}),
        ...(next(3) === 0 ? { kind: "gotcha" as const } : {}),
        ...(next(5) === 0 ? { status: "archived" as const } : {}),
        ...(next(4) === 0 ? { q: "orchard" } : {}),
      };
      buildProjections(f.store);
      const all = f.store.searchKnowledge({ ...scope, pageSize: 200 });
      if (all.outcome !== "knowledge") throw new Error("Expected Knowledge.");
      const doubted = inAttention(f, projectId);
      const reported = new Set(
        f.db
          .prepare("SELECT knowledge_id FROM knowledge_feedback WHERE reversed_at IS NULL")
          .all()
          .map((row) => String(row.knowledge_id)),
      );
      const stale = (item: KnowledgeRecord) => doubted.has(item.id);
      const unreported = (item: KnowledgeRecord) => item.status === "active" && !reported.has(item.id);
      for (const [name, filter, keep] of [
        ["stale", { possiblyStale: true }, stale],
        ["unreported", { unreported: true }, unreported],
        ["both", { possiblyStale: true, unreported: true }, (item) => stale(item) && unreported(item)],
      ] as Array<[keyof typeof hits, object, (item: KnowledgeRecord) => boolean]>) {
        const where = `history ${history}, ${name}`;
        const truth = all.items.filter(keep).map((item) => item.id);
        expect(knowledgePages(f, { ...scope, ...filter }), where).toEqual({ ids: truth, total: truth.length });
        expect(knowledgeCursor(f, { ...scope, ...filter }), where).toEqual(truth);
        hits[name] += truth.length;
      }
      vi.useRealTimers();
    }
    for (const count of Object.values(hits)) expect(count).toBeGreaterThan(50);
  });

  it("binds a cursor to each flag", () => {
    const f = fixture();
    const owner = f.project("bound");
    for (const key of ["a", "b"]) {
      f.store.recordKnowledge(
        {
          projectRoot: owner.root,
          idempotencyKey: key,
          kind: "gotcha",
          title: `Rule ${key}`,
          body: "Fictional body.",
        },
        "agent",
      );
    }
    const first = byCursor(f).searchByCursor({ unreported: true, limit: 1 });
    if (first.outcome !== "knowledge" || !("nextCursor" in first.completeness)) throw new Error("Expected a page.");
    const cursor = first.completeness.nextCursor;
    expect(byCursor(f).searchByCursor({ cursor }).outcome).toBe("invalid_cursor");
    expect(byCursor(f).searchByCursor({ unreported: true, possiblyStale: true, cursor }).outcome).toBe(
      "invalid_cursor",
    );
  });

  it("says why possibly stale Knowledge could not be told", () => {
    vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2030, 0, 1) });
    const f = fixture();
    const owner = f.project("unchecked");
    f.store.recordKnowledge(
      {
        projectRoot: owner.root,
        idempotencyKey: "one",
        kind: "gotcha",
        title: "Rule",
        body: "Fictional body.",
        appliesTo: ["src/a.ts"],
      },
      "agent",
    );
    vi.setSystemTime(Date.UTC(2030, 0, 2));
    f.finalize(owner, "later", { completedAt: new Date().toISOString(), files: ["src/a.ts"] });
    buildProjections(f.store);
    const restore = withholdStaleness(f.db);
    const completeness = stalenessPending("newer_version");
    expect(f.store.searchKnowledge({ possiblyStale: true })).toMatchObject({ items: [], completeness });
    restore();
    const told = f.store.searchKnowledge({ possiblyStale: true });
    expect(told).toMatchObject({ items: [{ title: "Rule" }] });
    expect(told).not.toHaveProperty("completeness");
  });
});
