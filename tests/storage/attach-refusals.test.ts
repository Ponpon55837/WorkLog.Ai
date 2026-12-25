// An attach, void, restore or correction writes nothing for a voided Session or a project that is no longer tracked,
// read in the transaction that would write.
import { afterEach, describe, expect, it, vi } from "vitest";
import { machine, type Machine } from "../helpers/two-machine-evidence.js";

afterEach(() => vi.restoreAllMocks());

const diagram = {
  title: "Flow",
  kind: "architecture" as const,
  formatVersion: 1 as const,
  source: JSON.stringify({ version: 1, nodes: [{ id: "hive", label: "Hive" }] }),
};

function world() {
  const m = machine();
  const finalized = m.store.finalizeSession({
    projectRoot: m.root,
    idempotencyKey: "refusals",
    title: "Run the suite",
    summary: "Ran it.",
    changedFiles: [],
  });
  if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
  const sessionId = finalized.session.id;
  const request = { sessionId, kind: "test", reference: "vitest:refusals", summary: "12 passed" };
  const attached = m.store.attachEvidence(request);
  const drawn = m.store.attachDiagram({ ...diagram, sessionId, idempotencyKey: "flow" });
  if (attached.outcome !== "evidence_attached" || drawn.outcome !== "diagram_attached") throw new Error("setup");
  return { m, sessionId, request, evidenceId: attached.evidence.id, diagramId: drawn.diagram.id };
}

type World = ReturnType<typeof world>;

const written = (m: Machine) =>
  JSON.stringify(
    ["evidence", "session_diagrams", "void_audit", "work_events", "sessions"].map((table) =>
      m.db.prepare(`SELECT * FROM ${table}`).all(),
    ),
  );

const voidEvidence = ({ m, evidenceId }: World) => {
  const voided = m.store.setEvidenceVoid({ evidenceId, voided: true, reason: "Misread." });
  if (voided.outcome !== "evidence_void_updated") throw new Error(voided.outcome);
  return voided.evidence.voided!.at;
};

const ATTACHES: Record<string, (w: World) => () => { outcome: string; cause?: string }> = {
  "new evidence": (w) => () => w.m.store.attachEvidence({ ...w.request, reference: "vitest:other" }),
  "the same evidence": (w) => () => w.m.store.attachEvidence(w.request),
  "a correction": (w) => {
    const correctsVoidedAt = voidEvidence(w);
    return () => w.m.store.attachEvidence({ ...w.request, summary: "2 failed", correctsVoidedAt });
  },
  "a new diagram": (w) => () =>
    w.m.store.attachDiagram({ ...diagram, sessionId: w.sessionId, idempotencyKey: "second" }),
  "the same diagram": (w) => () =>
    w.m.store.attachDiagram({ ...diagram, sessionId: w.sessionId, idempotencyKey: "flow" }),
};

describe("a voided Session takes no attachment", () => {
  it.each(Object.keys(ATTACHES))("says so for %s and writes nothing", (name) => {
    const w = world();
    const send = ATTACHES[name]!(w);
    w.m.store.setSessionVoid({ sessionId: w.sessionId, voided: true, reason: "Fixture." });
    const before = written(w.m);
    expect(send()).toMatchObject({ outcome: "skipped", cause: "session_voided", sessionId: w.sessionId });
    expect(written(w.m)).toBe(before);
  });
});

const WRITES: Record<string, (w: World) => () => { outcome: string }> = {
  ...ATTACHES,
  "a void of evidence": (w) => () =>
    w.m.store.setEvidenceVoid({ evidenceId: w.evidenceId, voided: true, reason: "Misread." }),
  "a restore of evidence": (w) => {
    voidEvidence(w);
    return () => w.m.store.setEvidenceVoid({ evidenceId: w.evidenceId, voided: false });
  },
  "a void of a diagram": (w) => () =>
    w.m.store.setDiagramVoid({ diagramId: w.diagramId, voided: true, reason: "Wrong." }),
  "a restore of a diagram": (w) => {
    w.m.store.setDiagramVoid({ diagramId: w.diagramId, voided: true, reason: "Wrong." });
    return () => w.m.store.setDiagramVoid({ diagramId: w.diagramId, voided: false });
  },
};

describe("a project paused before the write transaction begins", () => {
  it.each(Object.keys(WRITES))("writes nothing for %s", (name) => {
    const w = world();
    const send = WRITES[name]!(w);
    const before = written(w.m);
    // Another process pauses the project after the request arrived and before it holds the write lock.
    const exec = w.m.db.exec.bind(w.m.db);
    let pausing = true;
    vi.spyOn(w.m.db, "exec").mockImplementation((sql) => {
      if (pausing && sql === "BEGIN IMMEDIATE") {
        pausing = false;
        w.m.store.updateProject(w.m.projectId, { status: "paused" });
      }
      exec(sql);
    });
    expect(send()).toMatchObject({ outcome: "skipped" });
    expect(pausing).toBe(false);
    expect(written(w.m)).toBe(before);
  });
});
