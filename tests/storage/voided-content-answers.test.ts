// A voided diagram sent again is not a duplicate, and an import that leaves evidence voided says a correction waits.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMPORT_PATHS } from "../helpers/import-paths.js";
import { machine, send, type Machine } from "../helpers/two-machine-evidence.js";

const CORRECTED = "歷程說已更正，這台的證據仍是作廢";
const source = (label: string) => JSON.stringify({ version: 1, nodes: [{ id: "hive", label }] });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => vi.useRealTimers());

const tick = () => vi.setSystemTime(Date.now() + 60_000);

function record(m: Machine) {
  const finalized = m.store.finalizeSession({
    projectRoot: m.root,
    idempotencyKey: "voided-content",
    title: "Run the suite",
    summary: "Ran it.",
    changedFiles: [],
    verification: { status: "passed" },
  });
  if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
  return finalized.session.id;
}

describe("a voided diagram sent again", () => {
  it("says that it is voided, writes nothing and is attached again once restored", () => {
    const m = machine();
    const request = {
      sessionId: record(m),
      idempotencyKey: "flow",
      title: "Flow",
      kind: "architecture" as const,
      formatVersion: 1 as const,
      source: source("Hive"),
    };
    const attached = m.store.attachDiagram(request);
    if (attached.outcome !== "diagram_attached") throw new Error(attached.outcome);
    const { id } = attached.diagram;
    tick();
    m.store.setDiagramVoid({ diagramId: id, voided: true, reason: "Wrong flow." });
    const stored = () => JSON.stringify([m.db.prepare("SELECT * FROM session_diagrams").all()]);
    const before = stored();
    expect(m.store.attachDiagram(request)).toMatchObject({
      outcome: "diagram_voided",
      diagram: { id, voided: { reason: "Wrong flow." } },
    });
    expect(m.store.attachDiagram({ ...request, source: source("Comb") }).outcome).toBe("idempotency_conflict");
    expect(stored()).toBe(before);
    m.store.setDiagramVoid({ diagramId: id, voided: false });
    expect(m.store.attachDiagram(request)).toMatchObject({ outcome: "diagram_attached", duplicate: true });
  });
});

describe.each(IMPORT_PATHS)("the conflict of evidence this computer still holds voided (%s)", (path) => {
  function voidedOnBoth() {
    const a = machine();
    const sessionId = record(a);
    const request = { sessionId, kind: "test", reference: "vitest:orchard" };
    const attached = a.store.attachEvidence({ ...request, summary: "12 passed" });
    if (attached.outcome !== "evidence_attached") throw new Error(attached.outcome);
    tick();
    a.store.setEvidenceVoid({ evidenceId: attached.evidence.id, voided: true, reason: "Misread." });
    const b = machine(a.projectId);
    send(a, b, path);
    tick();
    const voidedAt = a.store.getSessionDetail(sessionId)!.evidence[0]!.voided!.at;
    return { a, b, request, id: attached.evidence.id, voidedAt };
  }

  const reasons = (result: ReturnType<typeof send>) =>
    result.conflictDetails.filter((conflict) => conflict.table === "evidence").map((conflict) => conflict.reason);
  /** Evidence changed on both computers apart is asked about, and shows both sides. */
  const questions = (result: ReturnType<typeof send>) =>
    result.asked
      .filter(({ table, origin }) => table === "evidence" && origin === "both_changed")
      .map(({ fields }) => fields);

  it("says that the history holds a correction", () => {
    const { a, b, request, voidedAt } = voidedOnBoth();
    a.store.attachEvidence({ ...request, summary: "2 failed", correctsVoidedAt: voidedAt });
    const [reason] = reasons(send(a, b, path, "merge"));
    expect(reason).toContain(CORRECTED);
    expect(b.store.getSessionDetail(request.sessionId)!.evidence[0]!.voided).toBeDefined();
  });

  it("does not say so when the other computer only restored it", () => {
    const { a, b, id } = voidedOnBoth();
    a.store.setEvidenceVoid({ evidenceId: id, voided: false });
    const [reason] = reasons(send(a, b, path, "merge"));
    expect(reason).toBeDefined();
    expect(reason).not.toContain(CORRECTED);
  });

  it("does not say so when the file only restored the text this computer had already corrected", () => {
    const { a, b, request, id, voidedAt } = voidedOnBoth();
    b.store.attachEvidence({ ...request, summary: "2 failed", correctsVoidedAt: voidedAt });
    tick();
    b.store.setEvidenceVoid({ evidenceId: id, voided: true, reason: "Wrong again." });
    tick();
    a.store.setEvidenceVoid({ evidenceId: id, voided: false });
    const result = send(a, b, path, "merge");
    expect(reasons(result)).toEqual([]);
    expect(questions(result)).toEqual([
      [
        { field: "summary", local: "2 failed", file: "12 passed" },
        { field: "void_state", local: "voided\nWrong again.", file: null },
      ],
    ]);
  });

  it("does not say so when this computer took the correction and voided it again", () => {
    const { a, b, request, id, voidedAt } = voidedOnBoth();
    a.store.attachEvidence({ ...request, summary: "2 failed", correctsVoidedAt: voidedAt });
    send(a, b, path);
    tick();
    b.store.setEvidenceVoid({ evidenceId: id, voided: true, reason: "Wrong again." });
    // The other computer's row moves on, still in effect with the corrected text.
    tick();
    a.store.setEvidenceVoid({ evidenceId: id, voided: true, reason: "Once more." });
    a.store.setEvidenceVoid({ evidenceId: id, voided: false });
    const result = send(a, b, path, "merge");
    expect(reasons(result)).toEqual([]);
    expect(questions(result)).toEqual([[{ field: "void_state", local: "voided\nWrong again.", file: null }]]);
  });

  it("does not say so when the file has it voided again", () => {
    const { a, b, request, id, voidedAt } = voidedOnBoth();
    a.store.attachEvidence({ ...request, summary: "2 failed", correctsVoidedAt: voidedAt });
    tick();
    a.store.setEvidenceVoid({ evidenceId: id, voided: true, reason: "Wrong again." });
    const [reason] = reasons(send(a, b, path, "merge"));
    expect(reason).toBeDefined();
    expect(reason).not.toContain(CORRECTED);
  });

  it("does not say so when this computer has it in effect", () => {
    const { a, b, request, id, voidedAt } = voidedOnBoth();
    a.store.attachEvidence({ ...request, summary: "2 failed", correctsVoidedAt: voidedAt });
    b.store.setEvidenceVoid({ evidenceId: id, voided: false });
    const result = send(a, b, path, "merge");
    expect(reasons(result)).toEqual([]);
    expect(questions(result)).toEqual([[{ field: "summary", local: "12 passed", file: "2 failed" }]]);
  });
});
