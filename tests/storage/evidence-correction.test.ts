// Voided evidence is corrected under its own reference: the same record takes the right summary and the Session keeps
// the text it had and why that was voided.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMPORT_PATHS } from "../helpers/import-paths.js";
import { machine, send, type Machine } from "../helpers/two-machine-evidence.js";

const RIGHT = "2 FAILED after the retry";
const WRONG = "12 passed on the first run";
const SECRET = ["ghp", "Ab1".repeat(12)].join("_");

beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(Date.UTC(2030, 0, 1, 12));
});

afterEach(() => vi.useRealTimers());

const tick = () => vi.setSystemTime(Date.now() + 60_000);

function voidedWorld(status: "passed" | "in_progress" = "passed") {
  const m = machine();
  const work = { projectRoot: m.root, idempotencyKey: "correction", title: "Run the suite", changedFiles: [] };
  const finalized = m.store.finalizeSession({ ...work, summary: "Ran it.", verification: { status } });
  if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
  const request = { sessionId: finalized.session.id, kind: "test", reference: "vitest:orchard" };
  tick();
  const attached = m.store.attachEvidence({ ...request, summary: WRONG });
  if (attached.outcome !== "evidence_attached") throw new Error(attached.outcome);
  tick();
  const voided = m.store.setEvidenceVoid({ evidenceId: attached.evidence.id, voided: true, reason: "Misread." });
  if (voided.outcome !== "evidence_void_updated") throw new Error(voided.outcome);
  tick();
  return { m, work, request, id: attached.evidence.id, voidedAt: voided.evidence.voided!.at };
}

const shown = (m: Machine, sessionId: string) =>
  m.store.getSessionDetail(sessionId)!.evidence.map((e) => [e.summary, Boolean(e.voided)]);
const notes = (m: Machine, sessionId: string) =>
  m.store.getSessionDetail(sessionId)!.events.filter((event) => event.details?.field === "evidence.summary");
const rows = (m: Machine) =>
  JSON.stringify(
    ["evidence", "void_audit", "work_events", "sessions"].map((t) => m.db.prepare(`SELECT * FROM ${t}`).all()),
  );
const graphed = (m: Machine, id: string) =>
  JSON.stringify(m.store.getGraph({ projectId: m.projectId, includeDerived: true })).includes(id);
const reported = (m: Machine) =>
  JSON.stringify(m.store.getReport({ language: "zh-TW", period: "day", date: "2030-01-01" }));

describe("correcting voided evidence", () => {
  it("keeps the reference and the record, and the history of both texts", () => {
    const { m, request, id, voidedAt } = voidedWorld();
    expect(graphed(m, id)).toBe(false);
    expect(reported(m)).not.toContain(WRONG);
    expect(m.store.attachEvidence({ ...request, summary: RIGHT, correctsVoidedAt: voidedAt })).toMatchObject({
      outcome: "evidence_attached",
      duplicate: false,
      evidence: { id, reference: request.reference, summary: RIGHT },
    });
    expect(shown(m, request.sessionId)).toEqual([[RIGHT, false]]);
    expect(notes(m, request.sessionId)).toMatchObject([
      { type: "note", details: { evidenceId: id, previous: WRONG, next: RIGHT, voidReason: "Misread." } },
    ]);
    expect(graphed(m, id)).toBe(true);
    expect(reported(m)).toContain(RIGHT);
    expect(reported(m)).not.toContain(WRONG);
  });

  it("answers every resend without reviving the voided text", () => {
    const { m, request, id, voidedAt } = voidedWorld();
    const correction = { ...request, summary: RIGHT, correctsVoidedAt: voidedAt };
    const other = "2020-01-01T00:00:00.000Z";
    const outcome = (sent: Parameters<typeof m.store.attachEvidence>[0]) => m.store.attachEvidence(sent).outcome;
    let before = rows(m);
    expect(outcome({ ...request, summary: WRONG, correctsVoidedAt: voidedAt })).toBe("evidence_voided");
    expect(outcome({ ...correction, correctsVoidedAt: other })).toBe("evidence_voided");
    expect(rows(m)).toBe(before);
    m.store.attachEvidence(correction);
    before = rows(m);
    expect(m.store.attachEvidence(correction)).toMatchObject({
      outcome: "evidence_attached",
      duplicate: true,
      evidence: { id, summary: RIGHT },
    });
    expect(outcome({ ...request, summary: WRONG })).toBe("idempotency_conflict");
    expect(outcome({ ...correction, summary: "Third text" })).toBe("idempotency_conflict");
    expect(rows(m)).toBe(before);
    tick();
    m.store.setEvidenceVoid({ evidenceId: id, voided: true, reason: "Wrong again." });
    before = rows(m);
    expect(outcome(correction)).toBe("evidence_voided");
    expect(outcome({ ...correction, summary: WRONG })).toBe("evidence_voided");
    expect(rows(m)).toBe(before);
    expect(outcome({ ...request, reference: "vitest:other", summary: "ok" })).toBe("evidence_attached");
  });

  // A field left out is not a wish for an empty summary.
  it.each([undefined, "", "   "])("takes no correction from a request without a summary (%j)", (summary) => {
    const { m, request, voidedAt } = voidedWorld();
    const before = rows(m);
    expect(m.store.attachEvidence({ ...request, summary, correctsVoidedAt: voidedAt }).outcome).toBe("evidence_voided");
    expect(rows(m)).toBe(before);
  });

  // A row an older version or a file wrote may hold text this version would mask or trim.
  it("compares the masked text, so a row stored unmasked is not revived by its own text", () => {
    const { m, request, id, voidedAt } = voidedWorld();
    const stored = `  Token ${SECRET} `;
    m.db.prepare("UPDATE evidence SET summary = ? WHERE id = ?").run(stored, id);
    const before = rows(m);
    for (const summary of [stored, `Token ${SECRET}`]) {
      expect(m.store.attachEvidence({ ...request, summary, correctsVoidedAt: voidedAt }).outcome).toBe(
        "evidence_voided",
      );
    }
    expect(rows(m)).toBe(before);
  });

  it("does not let a late correction answer a later void made in the same millisecond", () => {
    const { m, request, id, voidedAt } = voidedWorld();
    vi.setSystemTime(Date.parse(voidedAt));
    m.store.setEvidenceVoid({ evidenceId: id, voided: false });
    m.store.setEvidenceVoid({ evidenceId: id, voided: true, reason: "Wrong again." });
    expect(m.store.attachEvidence({ ...request, summary: RIGHT, correctsVoidedAt: voidedAt }).outcome).toBe(
      "evidence_voided",
    );
  });

  it("keeps the note when the start record is completed in place", () => {
    const { m, work, request, voidedAt } = voidedWorld("in_progress");
    m.store.attachEvidence({ ...request, summary: RIGHT, correctsVoidedAt: voidedAt });
    tick();
    const completed = m.store.finalizeSession({ ...work, summary: "Done.", verification: { status: "passed" } });
    expect(completed.outcome).toBe("finalized");
    expect(notes(m, request.sessionId)).toHaveLength(1);
  });

  const missing = IMPORT_PATHS.flatMap((path) => (["newer-wins", "merge"] as const).map((s) => [path, s] as const));

  // The other computer has the Session but not the evidence: it must not make a second record under the reference.
  it.each(missing)("refuses a correction of evidence this computer lacks (%s, %s)", (path, strategy) => {
    const a = machine();
    const finalized = a.store.finalizeSession({
      projectRoot: a.root,
      idempotencyKey: "missing",
      title: "Run the suite",
      summary: "Ran it.",
      changedFiles: [],
      verification: { status: "passed" },
    });
    if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
    const request = { sessionId: finalized.session.id, kind: "test", reference: "vitest:orchard" };
    const b = machine(a.projectId);
    send(a, b, path, strategy);
    tick();
    const attached = a.store.attachEvidence({ ...request, summary: WRONG });
    if (attached.outcome !== "evidence_attached") throw new Error(attached.outcome);
    const id = attached.evidence.id;
    tick();
    const voided = a.store.setEvidenceVoid({ evidenceId: id, voided: true, reason: "Misread." });
    if (voided.outcome !== "evidence_void_updated") throw new Error(voided.outcome);
    tick();
    const correction = { ...request, summary: RIGHT, correctsVoidedAt: voided.evidence.voided!.at };
    a.store.attachEvidence(correction);
    expect(a.store.attachEvidence(correction)).toMatchObject({ duplicate: true, evidence: { id } });
    const tables = () =>
      JSON.stringify(
        ["evidence", "void_audit", "work_events", "sessions", "projects"].map((t) =>
          b.db.prepare(`SELECT * FROM ${t}`).all(),
        ),
      );
    const before = tables();
    for (const summary of [RIGHT, undefined]) {
      expect(b.store.attachEvidence({ ...correction, summary })).toMatchObject({
        outcome: "idempotency_conflict",
        reason: expect.stringContaining("correctsVoidedAt"),
      });
    }
    expect(tables()).toBe(before);
    const ids = () => b.store.getSessionDetail(request.sessionId)!.evidence.map((e) => e.id);
    expect(send(a, b, path, strategy)).toMatchObject({
      outcome: "project_data_imported",
      // Evidence moves the Session's last touch, not the time of its content, so neither row conflicts (#659).
      conflicts: { evidence: 0, sessions: 0 },
    });
    expect(ids()).toEqual([id]);
    tick();
    a.store.setEvidenceVoid({ evidenceId: id, voided: true, reason: "Wrong again." });
    send(a, b, path, strategy);
    expect(ids()).toEqual([id]);
    // "merge" only adds: the copy already here stays as it is.
    const kept = strategy === "merge";
    expect(shown(b, request.sessionId)).toEqual([[RIGHT, !kept]]);
    expect(graphed(b, id)).toBe(kept);
    expect(reported(b).includes(RIGHT)).toBe(kept);
  });

  it.each(IMPORT_PATHS)("travels whole, and two corrections made apart are told on both computers (%s)", (path) => {
    const { m: a, request, voidedAt } = voidedWorld();
    const b = machine(a.projectId);
    send(a, b, path);
    a.store.attachEvidence({ ...request, summary: RIGHT, correctsVoidedAt: voidedAt });
    tick();
    b.store.attachEvidence({ ...request, summary: "3 FAILED", correctsVoidedAt: voidedAt });
    for (const [from, to] of [
      [a, b],
      [b, a],
      [a, b],
    ] as const)
      expect(send(from, to, path)).toMatchObject({
        conflictGroups: expect.arrayContaining([
          expect.objectContaining({ table: "evidence", category: "both_changed", count: 1 }),
        ]),
      });
    for (const [m, text] of [
      [a, RIGHT],
      [b, "3 FAILED"],
    ] as const) {
      expect(shown(m, request.sessionId)).toEqual([[text, false]]);
      expect(notes(m, request.sessionId)).toHaveLength(2);
      expect(m.store.attachEvidence({ ...request, summary: WRONG }).outcome).toBe("idempotency_conflict");
    }
  });

  it.each(IMPORT_PATHS)("takes a correction made after the other computer's, whatever the clock says (%s)", (path) => {
    const { m: a, request, id, voidedAt } = voidedWorld();
    a.store.attachEvidence({ ...request, summary: RIGHT, correctsVoidedAt: voidedAt });
    const b = machine(a.projectId);
    send(a, b, path);
    vi.setSystemTime(Date.now() - 24 * 3_600_000);
    const voided = b.store.setEvidenceVoid({ evidenceId: id, voided: true, reason: "Still wrong." });
    if (voided.outcome !== "evidence_void_updated") throw new Error(voided.outcome);
    b.store.attachEvidence({ ...request, summary: "3 FAILED", correctsVoidedAt: voided.evidence.voided!.at });
    send(b, a, path);
    send(a, b, path);
    for (const m of [a, b]) expect(shown(m, request.sessionId)).toEqual([["3 FAILED", false]]);
  });

  // The corrected row takes the moved-forward time; the work takes this computer's, so a later change still travels.
  it.each(["title", "verification"] as const)("lets a later %s travel after a fast clock attached it", (change) => {
    const hour = 3_600_000;
    const noon = Date.now();
    const fast = machine();
    const work = { projectRoot: fast.root, idempotencyKey: "ahead", title: "Run the suite", changedFiles: [] };
    const finalized = fast.store.finalizeSession({ ...work, summary: "Ran it.", verification: { status: "passed" } });
    if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
    const sessionId = finalized.session.id;
    const request = { sessionId, kind: "test", reference: "vitest:ahead" };
    // The record is made at the right time; only the attach comes from a clock an hour fast.
    vi.setSystemTime(noon + hour);
    fast.store.attachEvidence({ ...request, summary: WRONG });
    const a = machine(fast.projectId);
    send(fast, a, "bundle");
    vi.setSystemTime(noon + 60_000);
    const voided = a.store.setEvidenceVoid({
      evidenceId: a.store.getSessionDetail(sessionId)!.evidence[0]!.id,
      voided: true,
      reason: "Misread.",
    });
    if (voided.outcome !== "evidence_void_updated") throw new Error(voided.outcome);
    const workOf = (m: Machine) => {
      const { session } = m.store.getSessionDetail(sessionId)!;
      return [session.title, session.verification?.status];
    };
    vi.setSystemTime(noon + 180_000);
    a.store.attachEvidence({ ...request, summary: RIGHT, correctsVoidedAt: voided.evidence.voided!.at });
    const c = machine(fast.projectId);
    send(a, c, "bundle");
    vi.setSystemTime(noon + 300_000);
    if (change === "title") a.store.updateSessionTitle({ sessionId, title: "Renamed later" });
    else a.store.updateSessionVerification(sessionId, { status: "failed" });
    send(a, c, "bundle");
    expect(workOf(c)).toEqual(workOf(a));
  });

  it("reads the void time however it is spelled", () => {
    const attachedAt = Date.UTC(2030, 0, 2, 12, 1);
    vi.setSystemTime(attachedAt);
    const m = machine();
    const finalized = m.store.finalizeSession({
      projectRoot: m.root,
      idempotencyKey: "spelling",
      title: "Run the suite",
      summary: "Ran it.",
      changedFiles: [],
    });
    if (finalized.outcome !== "finalized") throw new Error(finalized.outcome);
    const request = { sessionId: finalized.session.id, kind: "test", reference: "vitest:spelling" };
    const attached = m.store.attachEvidence({ ...request, summary: WRONG });
    if (attached.outcome !== "evidence_attached") throw new Error(attached.outcome);
    vi.setSystemTime(attachedAt + 120);
    const voided = m.store.setEvidenceVoid({ evidenceId: attached.evidence.id, voided: true, reason: "Misread." });
    if (voided.outcome !== "evidence_void_updated") throw new Error(voided.outcome);
    const at = voided.evidence.voided!.at;
    expect(at.endsWith(".120Z")).toBe(true);
    const shorter = at.replace(/\.120Z$/, ".12Z");
    expect(m.store.attachEvidence({ ...request, summary: RIGHT, correctsVoidedAt: shorter }).outcome).toBe(
      "evidence_attached",
    );
    expect(shown(m, request.sessionId)).toEqual([[RIGHT, false]]);
  });

  it("masks both texts of the note and leaves nothing after the Session is deleted", () => {
    const { m, request, id, voidedAt } = voidedWorld();
    m.store.attachEvidence({ ...request, summary: `Token ${SECRET}`, correctsVoidedAt: voidedAt });
    expect(rows(m)).not.toContain(SECRET);
    m.store.setSessionVoid({ sessionId: request.sessionId, voided: true, reason: "Fixture." });
    m.store.deleteSession(request.sessionId);
    expect(rows(m)).not.toContain(id);
  });
});
