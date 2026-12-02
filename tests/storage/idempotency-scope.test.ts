import { describe, expect, it } from "vitest";
import { at, fixture } from "../helpers/repro-fixture.js";

function input(
  root: string,
  key: string,
  summary: string,
  verification: "passed" | "in_progress" | undefined = "passed",
) {
  return {
    projectRoot: root,
    idempotencyKey: key,
    title: `Title ${summary}`,
    summary,
    completedAt: at(1),
    workSummary: { outcomes: ["Outcome"], scope: ["src"], decisions: [], verification: [], nextSteps: [] },
    changedFiles: ["src/a.ts"],
    ...(verification ? { verification: { status: verification } } : {}),
  };
}

describe("idempotency keys belong to one owner (#660)", () => {
  it("answers a Session key held by another project with a conflict that names nothing of it", () => {
    const f = fixture();
    const first = f.project("first");
    const second = f.project("second");
    const own = f.store.finalizeSession(input(first.root, "k", "Secret first summary."));
    if (own.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    for (const summary of ["Secret first summary.", "Different summary."]) {
      const result = f.store.finalizeSession(input(second.root, "k", summary));
      expect(result).toMatchObject({ outcome: "idempotency_conflict", idempotencyKey: "k" });
      const text = JSON.stringify(result);
      for (const secret of [own.session.id, "Secret first summary.", first.id, "Repro first"]) {
        expect(text).not.toContain(secret);
      }
      expect(result).not.toHaveProperty("sessionId");
    }
    expect(f.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE project_id = ?").get(second.id)).toMatchObject({
      n: 0,
    });
  });

  it("never rewrites another project's start record", () => {
    const f = fixture();
    const first = f.project("first");
    const second = f.project("second");
    const start = f.store.finalizeSession(input(first.root, "start", "Start.", "in_progress"));
    if (start.outcome !== "finalized") throw new Error("Expected a start record.");
    expect(f.store.finalizeSession(input(second.root, "start", "Closing."))).toMatchObject({
      outcome: "idempotency_conflict",
    });
    expect(f.store.getSessionById(start.session.id)).toMatchObject({
      summary: "Start.",
      verification: { status: "in_progress" },
    });
  });

  it("keeps a retry, a rewrite of the project's own start record, and a conflicting summary working inside one project", () => {
    const f = fixture();
    const owner = f.project("own");
    const start = f.store.finalizeSession(input(owner.root, "same", "Start.", "in_progress"));
    if (start.outcome !== "finalized") throw new Error("Expected a start record.");
    const closed = f.store.finalizeSession(input(owner.root, "same", "Done."));
    expect(closed).toMatchObject({ outcome: "finalized", session: { id: start.session.id, summary: "Done." } });
    expect(f.store.finalizeSession(input(owner.root, "same", "Done."))).toMatchObject({ duplicate: true });
    expect(f.store.finalizeSession(input(owner.root, "same", "Other."))).toMatchObject({
      outcome: "idempotency_conflict",
      sessionId: start.session.id,
      existingSummary: "Done.",
      suggestedTool: "work_update_session_summary",
    });
  });

  it("refuses a summary update key that another Session used, without naming that Session", () => {
    const f = fixture();
    const first = f.project("first");
    const second = f.project("second");
    const a = f.finalize(first, "sa", { completedAt: at(1), files: ["src/a.ts"] });
    const b = f.finalize(second, "sb", { completedAt: at(1), files: ["src/b.ts"] });
    f.store.updateSessionSummary({ sessionId: a, idempotencyKey: "u", summary: "First update." });
    const result = f.store.updateSessionSummary({ sessionId: b, idempotencyKey: "u", summary: "First update." });
    expect(result).toMatchObject({ outcome: "summary_update_idempotency_conflict", sessionId: b });
    expect(JSON.stringify(result)).not.toContain(a);
    expect(f.store.getSessionById(b)?.summary).toBe("sb summary.");

    f.store.updateSessionWorkSummary({
      sessionId: a,
      idempotencyKey: "w",
      mode: "patch",
      workSummary: { outcomes: ["A"] },
    });
    const work = f.store.updateSessionWorkSummary({
      sessionId: b,
      idempotencyKey: "w",
      mode: "patch",
      workSummary: { outcomes: ["A"] },
    });
    expect(work).toMatchObject({ outcome: "work_summary_update_idempotency_conflict", sessionId: b });
    expect(JSON.stringify(work)).not.toContain(a);
  });

  it("does not hand another scope's report or backfill request back for a shared key", () => {
    const f = fixture();
    const first = f.project("first");
    const second = f.project("second");
    for (const [root, key] of [
      [first.root, "ra"],
      [second.root, "rb"],
    ] as const) {
      f.store.finalizeSession({
        projectRoot: root,
        idempotencyKey: key,
        title: "Missing metadata",
        summary: `Needs structured fields ${key}.`,
        completedAt: at(1),
      });
    }
    const report = { period: "day" as const, date: "2026-01-02", idempotencyKey: "shared" };
    const created = f.store.createReportSynthesisRequest({ ...report, projectId: first.id });
    expect(created).toMatchObject({ outcome: "report_synthesis_request", duplicate: false });
    expect(f.store.createReportSynthesisRequest({ ...report, projectId: first.id })).toMatchObject({ duplicate: true });
    const other = f.store.createReportSynthesisRequest({ ...report, projectId: second.id });
    expect(other).toMatchObject({ outcome: "idempotency_conflict", idempotencyKey: "shared" });
    expect(JSON.stringify(other)).not.toContain(first.id);
    expect(f.store.createReportSynthesisRequest(report)).toMatchObject({ outcome: "idempotency_conflict" });

    const backfill = f.store.createMetadataBackfillRequest({ projectId: first.id, idempotencyKey: "bk" });
    expect(backfill).toMatchObject({ outcome: "metadata_backfill_request", duplicate: false });
    expect(f.store.createMetadataBackfillRequest({ projectId: first.id, idempotencyKey: "bk" })).toMatchObject({
      duplicate: true,
    });
    const crossed = f.store.createMetadataBackfillRequest({ projectId: second.id, idempotencyKey: "bk" });
    expect(crossed).toMatchObject({ outcome: "idempotency_conflict", idempotencyKey: "bk" });
    expect(JSON.stringify(crossed)).not.toContain(first.id);
  });

  it("imports a Session whose key another project's Session holds as a conflict that merges and overwrites nothing", () => {
    const from = fixture();
    const source = from.project("source");
    const exported = from.store.finalizeSession(input(source.root, "shared", "Imported summary."));
    if (exported.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    const bundle = from.store.exportProjectData({ type: "project", projectId: source.id });

    const into = fixture();
    const holder = into.project("holder");
    const held = into.store.finalizeSession(input(holder.root, "shared", "Holder summary."));
    if (held.outcome !== "finalized") throw new Error("Expected a finalized Session.");
    const before = into.db.prepare("SELECT * FROM sessions WHERE id = ?").get(held.session.id);

    const preview = into.store.previewProjectDataImport({ bundle });
    expect(preview.conflictDetails).toContainEqual(
      expect.objectContaining({ table: "sessions", id: exported.session.id, category: "unique" }),
    );
    into.store.importProjectData({ bundle });
    expect(into.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE id = ?").get(exported.session.id)).toMatchObject({
      n: 0,
    });
    expect(into.db.prepare("SELECT * FROM sessions WHERE id = ?").get(held.session.id)).toEqual(before);
    expect(into.db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE idempotency_key = 'shared'").get()).toMatchObject({
      n: 1,
    });
  });
});
