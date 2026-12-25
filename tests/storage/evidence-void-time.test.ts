// The time of a void or restore is `max(now, the row's own version + 1 ms)`, whatever this computer's clock says.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMPORT_PATHS } from "../helpers/import-paths.js";
import { bundleOf, machine, receive, send, type Machine } from "../helpers/two-machine-evidence.js";

const NOON = Date.UTC(2030, 0, 1, 12);
const HOUR = 3_600_000;
const KINDS = ["evidence", "diagram"] as const;
type Kind = (typeof KINDS)[number];

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(NOON);
});

afterEach(() => vi.useRealTimers());

const tick = () => vi.setSystemTime(Date.now() + 60_000);

function record(m: Machine) {
  const finalized = m.store.finalizeSession({
    projectRoot: m.root,
    idempotencyKey: "void-time",
    title: "Run the suite",
    summary: "Ran it.",
    changedFiles: [],
    verification: { status: "passed" },
    diagrams: [
      {
        title: "Flow",
        kind: "architecture",
        formatVersion: 1,
        source: JSON.stringify({ version: 1, nodes: [{ id: "hive", label: "Hive" }] }),
      },
    ],
  });
  if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
  const attached = m.store.attachEvidence({ sessionId: finalized.session.id, kind: "test", reference: "vitest:void" });
  if (attached.outcome !== "evidence_attached") throw new Error(attached.outcome);
  return finalized.session.id;
}

const item = (m: Machine, sessionId: string, kind: Kind) => {
  const detail = m.store.getSessionDetail(sessionId)!;
  return kind === "evidence" ? detail.evidence[0]! : detail.diagrams[0]!;
};

function setVoid(m: Machine, sessionId: string, kind: Kind, voided: boolean) {
  const { id } = item(m, sessionId, kind);
  const change = { voided, ...(voided ? { reason: "Misread." } : {}) };
  if (kind === "evidence") m.store.setEvidenceVoid({ evidenceId: id, ...change });
  else m.store.setDiagramVoid({ diagramId: id, ...change });
  return item(m, sessionId, kind).voided?.at;
}

describe.each(KINDS)("the time of a void or restore of %s", (kind) => {
  it.each(IMPORT_PATHS)("a void on a slow computer is not undone by importing the older file again (%s)", (path) => {
    const a = machine();
    const sessionId = record(a);
    tick();
    setVoid(a, sessionId, kind, true);
    tick();
    setVoid(a, sessionId, kind, false);
    const older = bundleOf(a);
    const b = machine(a.projectId);
    receive(a, b, older, path);
    vi.setSystemTime(Date.now() - HOUR);
    setVoid(b, sessionId, kind, true);
    receive(a, b, older, path);
    expect(item(b, sessionId, kind).voided).toBeDefined();
    send(b, a, path);
    expect(item(a, sessionId, kind).voided).toBeDefined();
  });

  it("gives two voids in the same millisecond two different times", () => {
    const m = machine();
    const sessionId = record(m);
    const first = setVoid(m, sessionId, kind, true);
    setVoid(m, sessionId, kind, false);
    const second = setVoid(m, sessionId, kind, true);
    expect(Date.parse(second!)).toBeGreaterThan(Date.parse(first!));
  });
});
