// Where an undecided fork is told, at the edges: which projects count, what a reminder is made of, what a short context
// keeps, and what a decision leaves alone.
import { describe, expect, it, vi } from "vitest";
import type { ContextQueryResult } from "../../packages/core/src/index.js";
import { buildProjections } from "../helpers/build-projections.js";
import { forkReminders, keep, machine, record, type Machine } from "../helpers/knowledge-machines.js";

const HOUR = 3_600_000;

/** Records at a chosen time, so that what is newest does not depend on the speed of the computer. */
function recordAt(m: Machine, hour: number, title: string, supersedesId?: string): string {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2031, 0, 1) + hour * HOUR);
  return record(m, title, supersedesId);
}

/** A rule two others replaced, and one of those replaced by two again: two forks, one inside the other. */
function nested(m: Machine) {
  const rule = recordAt(m, 1, "Old rule");
  const x = recordAt(m, 2, "X", rule);
  const y = recordAt(m, 3, "Y", rule);
  const first = recordAt(m, 4, "X, one way", x);
  const second = recordAt(m, 5, "X, another way", x);
  return { rule, x, y, first, second };
}

function forkedWith(m: Machine, knowledgeId: string) {
  const result = m.store.getKnowledgeHistory({ projectRoot: m.root, knowledgeId });
  if (result.outcome !== "knowledge_history") throw new Error(result.outcome);
  return result.knowledge.forkedWith;
}

/** Every Knowledge id the context names, and whether that mention says it is forked. */
function mentions(context: ContextQueryResult): Array<{ id: string; forked: boolean }> {
  if (context.outcome !== "context") throw new Error(context.outcome);
  const items = [
    ...context.recentKnowledge,
    ...(context.relevant?.knowledge ?? []),
    ...(context.relevant?.supplements ?? []),
  ];
  return [
    ...items.map((item) => ({ id: item.id, forked: "forked" in item && item.forked === true })),
    ...(context.omitted ?? []).flatMap((omission) => [
      ...(omission.ids ?? []).map((id) => ({ id, forked: false })),
      ...(omission.entries ?? []).map((entry) => ({ id: entry.id, forked: entry.forked === true })),
    ]),
  ];
}

describe("which forks there are", () => {
  it("asks nothing while the project is paused", () => {
    const m = machine();
    nested(m);
    expect(forkReminders(m)).toHaveLength(2);
    m.store.updateProject(m.projectId, { status: "paused" });
    expect(forkReminders(m)).toEqual([]);
    m.store.updateProject(m.projectId, { status: "tracked" });
    expect(forkReminders(m)).toHaveLength(2);
  });

  it("does not count a replacement recorded in another project", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    record(m, "X", rule);
    const y = record(m, "Y", rule);
    // No writer of this app makes such a row; a database can still hold one.
    const db = m.store.databaseHandle;
    db.exec("PRAGMA foreign_keys = OFF");
    db.prepare("UPDATE knowledge SET project_id = 'another-project' WHERE id = ?").run(y);
    db.exec("PRAGMA foreign_keys = ON");
    expect(forkReminders(m)).toEqual([]);
  });
});

describe("what a fork reminder is made of", () => {
  it("counts the forks above an item and names the nearest one first", () => {
    const m = machine();
    const { x, y, first, second } = nested(m);
    expect(forkedWith(m, first)).toEqual({ sourceId: x, ids: [second, y], total: 2 });
  });

  it("is as new as its newest rule, and comes before newer work that is merely open", () => {
    const m = machine();
    const rule = recordAt(m, 1, "Old rule");
    recordAt(m, 2, "X", rule);
    recordAt(m, 3, "Y", rule);
    vi.setSystemTime(Date.UTC(2031, 0, 1) + 10 * HOUR);
    const session = m.store.finalizeSession({
      projectRoot: m.root,
      idempotencyKey: "pruning",
      title: "Prune the orchard",
      summary: "Pruned the orchard.",
      changedFiles: [],
      verification: { status: "passed" },
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["Burn the cuttings"] },
    });
    expect(session.outcome).toBe("finalized");
    const result = m.store.getAttention();
    if (result.outcome !== "attention") throw new Error(result.outcome);
    expect(result.items.map((item) => item.reason)).toEqual(["forked", "open"]);
    expect(result.items[0]!.updatedAt).toBe(new Date(Date.UTC(2031, 0, 1) + 3 * HOUR).toISOString());
  });
});

describe("reading a fork", () => {
  it("answers every rule in full up to twenty, and says when there are more", () => {
    const m = machine();
    const rule = record(m, "Old rule");
    const read = () => {
      const result = m.store.getKnowledgeFork({ projectRoot: m.root, knowledgeId: rule });
      if (result.outcome !== "knowledge_fork") throw new Error(result.outcome);
      return result;
    };
    const ids = [1, 2, 3].map((n) => record(m, `Rule ${n}`, rule));
    expect(read().rules.map(({ id }) => id)).toEqual(ids.sort());
    expect(read().rulesTruncated).toBeUndefined();
    for (let n = 4; n <= 21; n += 1) ids.push(record(m, `Rule ${n}`, rule));
    expect(read()).toMatchObject({ rulesTruncated: true });
    expect(read().ruleIds).toHaveLength(21);
    expect(read().rules).toHaveLength(20);
  });
});

describe("a context too long for its budget", () => {
  const filler = "The fictional orchard ledger keeps its verified pruning window and its source notes. ";

  it.each([
    ["recent Knowledge", 12, undefined, 12],
    ["Knowledge of the files asked about", 30, [`src/${"orchard-block-".repeat(25)}/prune.ts`], 22],
  ] as const)("says of every rule of a fork it names that it is forked (%s)", (_name, count, paths, listed) => {
    const m = machine();
    // The Sessions come first: one that came after a rule would put it in doubt, which lists it whatever its fork.
    for (let n = 0; n < 12; n += 1) {
      m.store.finalizeSession({
        projectRoot: m.root,
        idempotencyKey: `session-${n}`,
        title: `Orchard session ${n}`,
        summary: filler.repeat(6),
        changedFiles: paths ? [...paths] : [],
        verification: { status: "passed" },
        workSummary: {
          outcomes: [],
          scope: [],
          decisions: [filler.repeat(3)],
          verification: [],
          nextSteps: [filler.repeat(3)],
        },
      });
    }
    const rule = record(m, "Old rule");
    const forked = new Set(
      Array.from({ length: count }, (_, n) =>
        record(
          m,
          `Pruning rule ${n} ${filler}`,
          rule,
          paths ? { appliesTo: [paths[0].replace("prune.ts", "**")] } : {},
        ),
      ),
    );
    buildProjections(m.store);
    const context = m.store.getContext(m.root, { task: "pruning", ...(paths ? { paths: [...paths] } : {}) });
    const named = mentions(context).filter(({ id }) => forked.has(id));
    // Fewer would be a marked rule that stopped being listed by its id once the pointers were cut down.
    expect(new Set(named.map(({ id }) => id)).size).toBe(listed);
    expect(named.filter((mention) => !mention.forked)).toEqual([]);
  });
});

describe("a decision to keep every rule", () => {
  it("changes no rule, to the last column", () => {
    const m = machine();
    const rule = recordAt(m, 1, "Old rule");
    const ids = [recordAt(m, 2, "X", rule), recordAt(m, 3, "Y", rule)];
    vi.setSystemTime(Date.UTC(2031, 0, 1) + 10 * HOUR);
    const rows = () => m.store.databaseHandle.prepare("SELECT * FROM knowledge ORDER BY id").all();
    const before = rows();
    expect(keep(m, rule, ids).outcome).toBe("knowledge_fork_kept");
    expect(rows()).toEqual(before);
  });
});
