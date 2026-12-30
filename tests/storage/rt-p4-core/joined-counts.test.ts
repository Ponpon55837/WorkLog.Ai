import { afterAll, describe, expect, it, vi } from "vitest";
import { standingOf, VERSIONED_TABLES, type VersionedTable } from "../../../packages/core/src/index.js";
import { importAnswered, started } from "./chosen.js";
import { playJoined, wronglyJoined } from "./joined-counts.js";
import { cleanup, DIAGRAM, fileOf, twin, type Pc } from "./world.js";

vi.mock("node:crypto", async (original) => (await import("./ids.js")).ordered(await original()));

afterAll(cleanup, 300_000);
const seeds = Number(process.env.RT_SEEDS ?? 25);
const from = Number(process.env.RT_FROM ?? 1);
const steps = Number(process.env.RT_STEPS ?? 20);

type Edit = (pc: Pc, k: number) => unknown;
const idIn = (pc: Pc, table: string, where = "1") =>
  (pc.db.prepare(`SELECT id FROM ${table} WHERE ${where} ORDER BY id LIMIT 1`).get() as { id: string }).id;
const countOf = (pc: Pc, table: string) =>
  String(pc.db.prepare(`SELECT vv FROM ${table} WHERE id = ?`).get(idIn(pc, table))!.vv);
/** One change of a row of each table, which says another thing for another `k`. */
const EDITS: Readonly<Record<VersionedTable, Edit>> = {
  sessions: (pc, k) =>
    pc.store.updateSessionTitle({ sessionId: idIn(pc, "sessions", "title = 'Other'"), title: `Said ${k}` }),
  evidence: (pc, k) =>
    pc.store.setEvidenceVoid({ evidenceId: idIn(pc, "evidence"), voided: true, reason: `Reason ${k}` }),
  session_links: (pc, k) => {
    const [one, other] = pc.db
      .prepare("SELECT session_id, related_session_id FROM session_links")
      .all()
      .map(Object.values)[0]!;
    const link = { sessionId: one, relatedSessionId: other, relation: "continues", linked: k === 1 };
    pc.store.linkSessions(link as never, "web");
  },
  knowledge: (pc, k) =>
    pc.store.updateKnowledge({ projectRoot: pc.root, knowledgeId: idIn(pc, "knowledge"), body: `Said ${k}` }, "agent"),
  session_decisions: (pc, k) =>
    pc.store.reviewSessionDecision({
      decisionId: idIn(pc, "session_decisions"),
      projectRoot: pc.root,
      reviewStatus: k === 1 ? "confirmed" : "rejected",
    } as never),
  knowledge_pages: (pc, k) =>
    pc.store.updateKnowledgePage({
      pageId: idIn(pc, "knowledge_pages"),
      title: `Page ${k}`,
      sections: [{ heading: "H", content: `Said ${k}`, sourceSessionIds: [idIn(pc, "sessions")] }],
    }),
  session_diagrams: (pc, k) =>
    pc.store.setDiagramVoid({
      diagramId: idIn(pc, "session_diagrams", "title = 'Attached'"),
      voided: true,
      reason: `Reason ${k}`,
    }),
  knowledge_candidates: (pc, k) =>
    pc.store.decideKnowledgeCandidate({
      candidateId: idIn(pc, "knowledge_candidates"),
      decision: k === 1 ? "accept" : "reject",
    }),
  outstanding_items: (pc, k) =>
    pc.store.updateOutstandingItemStatus(idIn(pc, "outstanding_items"), k === 1 ? "completed" : "not_needed", "web"),
};

describe.each(VERSIONED_TABLES)("a row of %s that says another thing on each computer", (table) => {
  /** A row of the table changed on both, each knowing the other's nothing of. */
  function changed(changes: readonly number[]): [Pc, Pc] {
    const a = started(["link", "candidate"], () => 0);
    const session = idIn(a, "sessions", "title <> 'Other'");
    const drawing = { kind: "architecture", formatVersion: 1, title: "Attached", source: DIAGRAM("D") };
    a.store.attachDiagram({ sessionId: session, idempotencyKey: "d", ...drawing } as never);
    const b = twin(a, "B");
    for (const k of changes) EDITS[table](k === 1 ? a : b, k);
    return [a, b];
  }

  const ANSWERS = (["merge", "newer-wins"] as const).flatMap((strategy) =>
    (["file", "local", "undecided"] as const).flatMap((side) =>
      [false, true].map((streamed) => [strategy, side, streamed] as const),
    ),
  );
  it.each(ANSWERS)(
    "is asked once and takes the answer it was given: %s, %s, streamed %s",
    (strategy, side, streamed) => {
      const [a, b] = changed([1, 2]);
      const file = fileOf(b);
      const answer = () => importAnswered(a, file, strategy, () => side, streamed);
      const { rows, result, unheeded, unheard } = answer();
      // The text of a page is no question of a merge, which tells it among what it left out.
      if (table === "knowledge_pages" && strategy === "merge") {
        expect([rows, result.conflictDetails.map((each) => each.table)]).toEqual([[], expect.arrayContaining([table])]);
        expect([unheeded, unheard, answer().result.changed]).toEqual([[], [], false]);
        return;
      }
      expect(rows.map((row) => row.table)).toContain(table);
      expect([result.taken, unheeded, unheard]).toEqual([
        { file: 0, local: 0, undecided: 0, [side]: rows.length },
        [],
        [],
      ]);
      expect(answer().rows.map(({ id }) => id)).toEqual(side === "undecided" ? rows.map(({ id }) => id) : []);
    },
  );

  it.each([
    ["only the other changed it, and only what is new is taken", "merge", [2]],
    ["both changed it, and only what is new is taken", "merge", [1, 2]],
    ["both changed it, and the question is left open", "newer-wins", [1, 2]],
  ] as const)("counts nothing of the file's where %s", (_, strategy, changes) => {
    const [a, b] = changed(changes);
    const vectors = () => a.db.prepare(`SELECT id, vv FROM ${table} ORDER BY id`).all();
    const [before, file, counted] = [fileOf(a), fileOf(b), vectors()];
    expect(vectors()).not.toEqual(b.db.prepare(`SELECT id, vv FROM ${table} ORDER BY id`).all());
    importAnswered(a, file, strategy, () => "undecided");
    expect(vectors().filter(({ id }) => counted.some((each) => each.id === id))).toEqual(counted);
    expect(wronglyJoined({ before, file, after: fileOf(a) }, () => "undecided")).toEqual([]);
  });
});

const MAKER_OPS = ["remake", "review", "again"] as const;

// Each made the change without the other's, so only the import can tell that the row here says all the file does.
describe.each(["session_links", "evidence", "outstanding_items"] as const)(
  "a row of %s both changed alike",
  (table) => {
    it.each(["merge", "newer-wins"] as const)("counts both, so its next change is taken unasked, by %s", (strategy) => {
      const a = started(["link", "candidate"], () => 0);
      const b = twin(a, "B");
      for (const pc of [a, b]) EDITS[table](pc, 2);
      expect(standingOf(countOf(b, table), countOf(a, table))).toBe("diverged");
      importAnswered(a, fileOf(b), strategy, () => "undecided");
      expect(standingOf(countOf(b, table), countOf(a, table))).toBe("older");
      EDITS[table](a, 1);
      expect(importAnswered(b, fileOf(a), "newer-wins", () => "undecided").rows).toEqual([]);
      expect(countOf(b, table)).toBe(countOf(a, table));
    });
  },
);

describe("an import adds counts to a row only where it knows what they stand for", () => {
  it.each([
    [2, "whole projects", undefined],
    [3, "whole projects", undefined],
    [4, "whole projects", undefined],
    [2, "makers and reviews", MAKER_OPS],
    [3, "makers and reviews", MAKER_OPS],
  ] as const)(
    "over random histories on %i computers of %s",
    (computers, _, names) => {
      const kinds = new Map<string, { n: number; shortest: string }>();
      let changed = 0;
      const alike = new Set<string>();
      for (let seed = from; seed < from + seeds; seed += 1) {
        const { faults, tally } = playJoined(seed, computers, steps, names && [...names]);
        changed += tally.grown;
        for (const table of tally.alike.keys()) alike.add(table);
        for (const [fault, trail] of faults) {
          const had = kinds.get(fault);
          const shortest = !had || trail.length < had.shortest.length ? trail : had.shortest;
          kinds.set(fault, { n: (had?.n ?? 0) + 1, shortest });
        }
      }
      if (process.env.RT_LOG)
        console.log([...kinds].map(([kind, { n, shortest }]) => `${kind} ×${n}\n    ${shortest}`).join("\n"));
      expect(changed).toBeGreaterThan(0);
      expect([...kinds]).toEqual([]);
      expect(alike.size).toBeGreaterThan(0);
    },
    3_000_000,
  );
});
