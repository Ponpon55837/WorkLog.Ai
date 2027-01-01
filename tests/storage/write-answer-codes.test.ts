import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { FinalizeSessionInput } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";

// Where the store writes a sentence for a person it gives the code of the same fact: a reader of the answer never reads
// the sentence to tell one cause from another.

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0).reverse()) cleanup();
});

function setup() {
  const store = new WorkIntelligenceStore(":memory:");
  const tracked = (name: string) => {
    const root = mkdtempSync(join(tmpdir(), "wi-answer-codes-"));
    cleanups.push(() => rmSync(root, { recursive: true, force: true }));
    const project = store.addProject(name, root);
    store.updateProject(project.id, { status: "tracked" });
    return { root, id: project.id };
  };
  const project = tracked("Codes");
  cleanups.push(() => store.close());
  const finalize = (key: string, overrides: Partial<FinalizeSessionInput> = {}) => {
    const result = store.finalizeSession({
      projectRoot: project.root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `Fictional ${key}.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      verification: { status: "not_run" },
      ...overrides,
    });
    if (result.outcome !== "finalized") throw new Error(result.outcome);
    return result.session.id;
  };
  return { store, project, tracked, finalize, db: (store as unknown as { db: DatabaseSync }).db };
}

describe("codes beside the sentences of a write's answer", () => {
  it("a refused link", () => {
    const { store, tracked, finalize } = setup();
    const id = finalize("one");
    const other = tracked("Other");
    const elsewhere = finalize("elsewhere", { projectRoot: other.root });
    store.updateProject(other.id, { status: "paused" });
    const link = (relatedSessionId: string) =>
      store.linkSessions({ sessionId: id, relatedSessionId, relation: "related", linked: true }, "agent");
    const refused = { outcome: "invalid_link", sessionId: id };
    expect(link(id)).toEqual({ ...refused, code: "same_session", reason: "A Session cannot be linked to itself." });
    expect(link("missing")).toEqual({
      ...refused,
      code: "related_not_found",
      reason: "The related Session does not exist.",
    });
    expect(link(elsewhere)).toEqual({
      ...refused,
      code: "related_not_tracked",
      reason: "The related Session belongs to a project that is not tracked.",
    });
    // Finalize answers the same code.
    const saved = store.finalizeSession({
      projectRoot: store.getSessionDetail(id)!.project.rootPath,
      idempotencyKey: "linked",
      title: "Linked",
      summary: "Fictional.",
      changedFiles: [],
      relatedSessionIds: ["missing"],
    } as FinalizeSessionInput);
    expect(saved).toMatchObject({
      referenceWarnings: [{ id: "missing", list: "relatedSessionIds", code: "related_not_found" }],
    });
  });

  it("a key used before: by another request, or by one an earlier version kept too little of", () => {
    const { store, finalize, db } = setup();
    const sessionId = finalize("keys");
    const key = { sessionId, idempotencyKey: "key" };
    const summary = (text: string) => store.updateSessionSummary({ ...key, summary: text });
    const work = (text: string) =>
      store.updateSessionWorkSummary({ ...key, mode: "patch", workSummary: { scope: [text] } }, "web");
    const edits = () =>
      store.saveSessionEdits(
        { ...key, title: "Other", baseVersion: store.getSessionById(sessionId)!.writeRevision! },
        "web",
      );
    summary("One.");
    work("One.");
    const differs = { cause: "content_differs", reason: expect.stringContaining("已經用於不同的 Session") };
    expect(summary("Two.")).toMatchObject({ outcome: "summary_update_idempotency_conflict", ...differs });
    expect(work("Two.")).toMatchObject({ outcome: "work_summary_update_idempotency_conflict", ...differs });
    expect(edits()).toMatchObject({ outcome: "session_edits_idempotency_conflict", ...differs });

    db.prepare("UPDATE session_summary_updates SET summary = 'kept by an earlier version'").run();
    db.prepare("UPDATE session_work_summary_updates SET work_summary_json = '{}'").run();
    const unconfirmed = { cause: "unconfirmed", reason: expect.stringContaining("無法確認") };
    expect(summary("One.")).toMatchObject({ outcome: "summary_update_idempotency_conflict", ...unconfirmed });
    expect(work("One.")).toMatchObject({ outcome: "work_summary_update_idempotency_conflict", ...unconfirmed });
    // Nobody can read what the row is of, so it can be this save.
    expect(edits()).toMatchObject({ outcome: "session_edits_idempotency_conflict", ...unconfirmed });
    // Only a summary update of an earlier version kept copies: a save is another request.
    db.prepare("UPDATE session_summary_updates SET resulting_summary = 'One.'").run();
    expect(edits()).toMatchObject({ outcome: "session_edits_idempotency_conflict", ...differs });
  });

  it("each time of a metadata update it warns of, in the order of the sentences", () => {
    const { store, finalize } = setup();
    const sessionId = finalize("times", {
      startedAt: "2026-05-01T08:00:00.000Z",
      completedAt: "2026-05-01T09:00:00.000Z",
    });
    const update = (times: { startedAt?: string; completedAt?: string }) => {
      const result = store.updateSessionMetadata({ sessionId, ...times });
      if (result.outcome !== "updated") throw new Error(result.outcome);
      return [result.timestampWarningCodes, result.timestampWarnings];
    };
    expect(update({ startedAt: "2026-05-01T08:10:00.000Z" })).toEqual([undefined, undefined]);
    expect(update({ completedAt: "2026-04-01T09:00:00.000Z" })).toEqual([
      ["completed_before_started"],
      [expect.stringMatching(/^completedAt .* is before startedAt /)],
    ]);
    expect(update({ startedAt: "2026-05-02T09:00:00.000Z" })).toEqual([
      ["started_after_completed"],
      [expect.stringMatching(/^startedAt .* is after completedAt /)],
    ]);
    expect(update({ startedAt: "2026-04-01T09:00:00.000Z" })).toEqual([
      ["long_segment"],
      [expect.stringContaining("days before completedAt")],
    ]);
    expect(update({ completedAt: "2026-03-01T09:00:00.000Z" })).toEqual([
      ["completed_before_started", "long_segment"],
      [expect.stringContaining("is before startedAt"), expect.stringContaining("days before completedAt")],
    ]);
  });

  it("each Knowledge id it did not record as sent, with the list that holds it", () => {
    const { store, finalize } = setup();
    const sessionId = finalize("knowledge");
    const result = store.updateSessionMetadata({
      sessionId,
      appliedKnowledgeIds: ["a", "both", "a"],
      contradictedKnowledgeIds: ["both", "c: d"],
    });
    expect(result).toMatchObject({
      knowledgeWarningItems: [
        { id: "both", code: "in_both_lists" },
        { id: "a", code: "applied_not_found" },
        { id: "both", code: "contradicted_not_found" },
        { id: "c: d", code: "contradicted_not_found" },
      ],
    });
    const plain = store.updateSessionMetadata({ sessionId, startedAt: undefined });
    expect(plain).not.toHaveProperty("knowledgeWarningItems");
    expect(plain).not.toHaveProperty("timestampWarningCodes");
  });

  it("what is attached to a voided Session, and no text of it", () => {
    const { store, project, finalize } = setup();
    const sessionId = finalize("voided");
    const key = { sessionId, idempotencyKey: "voided-key" };
    store.setSessionVoid({ sessionId, voided: true, reason: "Test" });
    const save = () => {
      const baseVersion = store.getSessionById(sessionId)!.writeRevision!;
      return store.saveSessionEdits({ sessionId, idempotencyKey: "save-key", title: "Newer", baseVersion }, "web");
    };
    const attach = () => store.attachEvidence({ sessionId, kind: "test", reference: "synthetic.log" });
    expect(attach()).toMatchObject({ outcome: "skipped", projectStatus: "tracked", cause: "session_voided" });
    const texts = [
      () => store.updateSessionTitle({ sessionId, title: "New" }),
      () => store.updateSessionWorkSummary({ ...key, mode: "patch", workSummary: { scope: ["New"] } }, "web"),
      save,
    ];
    expect(texts.map((write) => write().outcome)).toEqual([
      "title_updated",
      "work_summary_updated",
      "session_edits_saved",
    ]);
    expect(store.getSessionById(sessionId)).toMatchObject({ title: "Newer", workSummary: { scope: ["New"] } });
    store.updateProject(project.id, { status: "paused" });
    for (const write of [...texts, attach]) {
      const refused = write();
      expect(refused).toMatchObject({ outcome: "skipped", projectStatus: "paused" });
      expect(refused).not.toHaveProperty("cause");
    }
  });
});
