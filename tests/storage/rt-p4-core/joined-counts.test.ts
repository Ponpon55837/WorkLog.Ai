import { afterAll, describe, expect, it, vi } from "vitest";
import { VERSIONED_TABLES, type VersionedTable } from "../../../packages/core/src/index.js";
import { importAnswered, started } from "./chosen.js";
import { playJoined, wronglyJoined } from "./joined-counts.js";
import { cleanup, DIAGRAM, fileOf, twin, type Pc } from "./world.js";

vi.mock("node:crypto", async (original) => (await import("./ids.js")).ordered(await original()));

afterAll(cleanup, 300_000);
const seeds = Number(process.env.RT_SEEDS ?? 25);
const from = Number(process.env.RT_FROM ?? 1);
const steps = Number(process.env.RT_STEPS ?? 20);
/** What `makers.test.ts` holds by its shortest histories, until it is mended. */
const KNOWN =
  /^(session_decisions joined .*: apart in ([\w,]+,)?origin.*, still in ([\w,]+,)?origin|a decision |the Session )/;

type Edit = (pc: Pc, k: number) => unknown;
const idIn = (pc: Pc, table: string, where = "1") =>
  (pc.db.prepare(`SELECT id FROM ${table} WHERE ${where} ORDER BY id LIMIT 1`).get() as { id: string }).id;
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
    pc.store.updateKnowledge({ projectRoot: pc.root, knowledgeId: idIn(pc, "knowledge"), body: `Said ${k}` }),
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
    pc.store.updateOutstandingItemStatus(idIn(pc, "outstanding_items"), k === 1 ? "completed" : "not_needed"),
};

describe.each(VERSIONED_TABLES)("a row of %s that says another thing on each computer", (table) => {
  it.each([
    ["only the other changed it, and only what is new is taken", "merge", [2]],
    ["both changed it, and only what is new is taken", "merge", [1, 2]],
    ["both changed it, and the question is left open", "newer-wins", [1, 2]],
  ] as const)("counts nothing of the file's where %s", (_, strategy, changes) => {
    const a = started(["link", "candidate"], () => 0);
    const session = idIn(a, "sessions", "title <> 'Other'");
    const drawing = { kind: "architecture", formatVersion: 1, title: "Attached", source: DIAGRAM("D") };
    a.store.attachDiagram({ sessionId: session, idempotencyKey: "d", ...drawing } as never);
    const b = twin(a, "B");
    for (const k of changes) EDITS[table](k === 1 ? a : b, k);
    const vectors = () => a.db.prepare(`SELECT id, vv FROM ${table} ORDER BY id`).all();
    const [before, file, counted] = [fileOf(a), fileOf(b), vectors()];
    expect(vectors()).not.toEqual(b.db.prepare(`SELECT id, vv FROM ${table} ORDER BY id`).all());
    importAnswered(a, file, strategy, () => "undecided");
    expect(vectors().filter(({ id }) => counted.some((each) => each.id === id))).toEqual(counted);
    expect(wronglyJoined({ before, file, after: fileOf(a) }, () => "undecided")).toEqual([]);
  });
});

describe("an import adds counts to a row only where it knows what they stand for", () => {
  it.each([2, 3, 4])(
    "over random histories of whole projects on %i computers",
    (computers) => {
      const kinds = new Map<string, { n: number; shortest: string }>();
      let changed = 0;
      for (let seed = from; seed < from + seeds; seed += 1) {
        const { faults, tally } = playJoined(seed, computers, steps);
        changed += tally.grown;
        for (const [fault, trail] of faults) {
          const had = kinds.get(fault);
          const shortest = !had || trail.length < had.shortest.length ? trail : had.shortest;
          kinds.set(fault, { n: (had?.n ?? 0) + 1, shortest });
        }
      }
      if (process.env.RT_LOG)
        console.log([...kinds].map(([kind, { n, shortest }]) => `${kind} ×${n}\n    ${shortest}`).join("\n"));
      expect(changed).toBeGreaterThan(0);
      expect([...kinds].filter(([kind]) => !KNOWN.test(kind))).toEqual([]);
    },
    3_000_000,
  );
});
