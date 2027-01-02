import { rmSync } from "node:fs";
import { afterEach, describe, expect, it } from "vitest";
import type { VerificationSummary } from "../../packages/core/src/index.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { normalizeVerification, sameVerification } from "../../packages/storage/src/session-record-codecs.js";
import { findVerificationGapsHint } from "../../packages/storage/src/verification-gaps-hint.js";
import { GAP_CASES, type GapCase } from "./verification-gaps-cases.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

function setup() {
  const root = makeTemporaryDirectory("wi-gaps-fixture-");
  directories.push(root);
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("Fictional gaps", root);
  store.updateProject(project.id, { status: "tracked" });
  function finalize(
    key: string,
    verification: VerificationSummary | undefined,
    workSummary: Partial<{ verification: string[]; nextSteps: string[] }> = {},
  ) {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Fixture ${key}`,
      summary: "Synthetic completed checkpoint.",
      changedFiles: [],
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [], ...workSummary },
      ...(verification ? { verification } : {}),
    });
    if (result.outcome !== "finalized") throw new Error("Expected tracked fixture");
    return result;
  }
  return { store, project, root, finalize };
}

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

describe("verification gaps storage", () => {
  it("normalizes gaps and compares them by value, keeping omitted and empty lists distinct", () => {
    expect(normalizeVerification({ status: "passed", gaps: [" a ", "", "b"] })).toEqual({
      status: "passed",
      gaps: ["a", "b"],
    });
    expect(normalizeVerification({ status: "passed", gaps: [] })).toEqual({ status: "passed", gaps: [] });
    expect(normalizeVerification({ status: "passed" })).not.toHaveProperty("gaps");

    expect(sameVerification({ status: "passed", gaps: ["a"] }, { status: "passed", gaps: ["a"] })).toBe(true);
    expect(sameVerification({ status: "passed", gaps: ["a"] }, { status: "passed", gaps: ["b"] })).toBe(false);
    expect(sameVerification({ status: "passed", gaps: ["a"] }, { status: "passed", gaps: ["a", "b"] })).toBe(false);
    expect(sameVerification({ status: "passed" }, { status: "passed", gaps: [] })).toBe(false);
    expect(sameVerification({ status: "passed", gaps: [] }, { status: "passed" })).toBe(false);
    expect(sameVerification({ status: "passed" }, { status: "passed" })).toBe(true);
  });

  it("stores gaps, [] and omitted gaps exactly as sent", () => {
    const { store, finalize } = setup();
    const withGaps = finalize("with", { status: "passed", gaps: ["Windows 實機未測"] }).session.id;
    const empty = finalize("empty", { status: "passed", gaps: [] }).session.id;
    const omitted = finalize("omitted", { status: "passed" }).session.id;

    expect(store.getSessionById(withGaps)?.verification).toEqual({ status: "passed", gaps: ["Windows 實機未測"] });
    expect(store.getSessionById(empty)?.verification).toEqual({ status: "passed", gaps: [] });
    expect(store.getSessionById(omitted)?.verification).toEqual({ status: "passed" });
  });

  it("replays the same key without a second history entry and keeps the stored gaps", () => {
    const { store, finalize } = setup();
    const verification: VerificationSummary = { status: "passed", gaps: ["iOS 未測"] };
    const first = finalize("replay", verification);
    const replay = finalize("replay", verification);

    expect(replay.duplicate).toBe(true);
    expect(replay.session.id).toBe(first.session.id);
    expect(replay.session.verification).toEqual(verification);
    expect(store.getSessionDetail(first.session.id)?.verificationHistory).toHaveLength(0);
  });

  it("completes an in_progress start record with gaps and records the change", () => {
    const { store, finalize } = setup();
    const id = finalize("start", { status: "in_progress" }).session.id;
    const completed = finalize("start", { status: "passed", gaps: ["Safari 未測"] });

    expect(completed.session.id).toBe(id);
    expect(store.getSessionById(id)?.verification).toEqual({ status: "passed", gaps: ["Safari 未測"] });
    expect(store.getSessionDetail(id)?.verificationHistory).toMatchObject([
      { previous: { status: "in_progress" }, resulting: { status: "passed", gaps: ["Safari 未測"] } },
    ]);
  });

  it("audits gap changes, treats identical gaps as unchanged and drops them when the status leaves passed", () => {
    const { store, finalize } = setup();
    const id = finalize("audit", { status: "passed" }).session.id;

    expect(store.updateSessionVerification(id, { status: "passed", gaps: ["A 未測"] }, "web")).toMatchObject({
      outcome: "updated",
      previous: { status: "passed" },
    });
    expect(store.updateSessionVerification(id, { status: "passed", gaps: [" A 未測 "] }, "web")).toMatchObject({
      unchanged: true,
    });
    expect(store.updateSessionVerification(id, { status: "passed", gaps: [] }, "web")).not.toHaveProperty("unchanged");
    expect(store.updateSessionVerification(id, { status: "failed" }, "agent")).not.toHaveProperty("unchanged");

    const history = store.getSessionDetail(id)?.verificationHistory ?? [];
    expect(history.map((entry) => entry.resulting)).toEqual([
      { status: "failed" },
      { status: "passed", gaps: [] },
      { status: "passed", gaps: ["A 未測"] },
    ]);
    expect(history[2]?.previous).toEqual({ status: "passed" });
    expect(store.getSessionById(id)?.verification).toEqual({ status: "failed" });
  });

  it("updates gaps through session metadata as an audited verification change", () => {
    const { store, finalize } = setup();
    const id = finalize("metadata", { status: "passed" }).session.id;
    store.updateSessionMetadata({ sessionId: id, verification: { status: "passed", gaps: ["B 未測"] } });

    expect(store.getSessionById(id)?.verification).toEqual({ status: "passed", gaps: ["B 未測"] });
    expect(store.getSessionDetail(id)?.verificationHistory).toHaveLength(1);
  });

  it("masks secrets in gaps like other verification text", () => {
    const { store, finalize } = setup();
    const token = `ghp_${"G".repeat(36)}`;
    const result = finalize("secret", { status: "passed", gaps: [`staging used ${token}`] });
    const stored = store.getSessionById(result.session.id)?.verification?.gaps?.[0] ?? "";
    expect(stored).not.toContain(token);
    expect(result.redactions?.total).toBeGreaterThan(0);

    const updated = store.updateSessionVerification(
      result.session.id,
      { status: "passed", gaps: [`again ${token}`] },
      "agent",
    );
    expect(JSON.stringify(updated)).not.toContain(token);
    expect(JSON.stringify(store.getSessionDetail(result.session.id)?.verificationHistory)).not.toContain(token);
  });

  it("reminds to record follow-up when gaps exist but nextSteps is empty, and only then", () => {
    const { finalize } = setup();
    const empty = finalize("hint-empty", { status: "passed", gaps: ["實機未測"] });
    expect(empty.verificationGapsHint).toContain("nextSteps");

    const withNext = finalize("hint-next", { status: "passed", gaps: ["實機未測"] }, { nextSteps: ["補測實機"] });
    expect(withNext.verificationGapsHint).toBeUndefined();

    const failedGaps = finalize("hint-failed", { status: "failed", gaps: ["實機未測"] });
    expect(failedGaps.verificationGapsHint).toBeUndefined();

    const none = finalize("hint-none", { status: "passed", gaps: [] });
    expect(none.verificationGapsHint).toBeUndefined();

    const replay = finalize("hint-empty", { status: "passed", gaps: ["實機未測"] });
    expect(replay.duplicate).toBe(true);
    expect(replay.verificationGapsHint).toBe(empty.verificationGapsHint);
  });

  it("suggests listing gaps when a passed record's verification text mentions unrun work", () => {
    const { finalize } = setup();
    const phrases = ["實機未執行", "Safari 未驗證", "沒有執行 e2e", "e2e not run", "Windows not verified"];
    for (const [index, phrase] of phrases.entries()) {
      const hinted = finalize(`text-${index}`, { status: "passed" }, { verification: [phrase] });
      expect(hinted.verificationGapsHint, phrase).toContain("verification.gaps");
    }
    const fromSummary = finalize("summary", { status: "passed", summary: "Unit tests passed; e2e not run." });
    expect(fromSummary.verificationGapsHint).toContain("verification.gaps");
  });

  it("stays quiet when the keywords do not apply", () => {
    const { finalize } = setup();
    expect(
      finalize("clean", { status: "passed" }, { verification: ["All checks passed."] }).verificationGapsHint,
    ).toBeUndefined();
    expect(
      finalize("declared", { status: "passed", gaps: [] }, { verification: ["未執行的測試已補跑"] })
        .verificationGapsHint,
    ).toBeUndefined();
    expect(
      finalize("failed", { status: "failed" }, { verification: ["e2e not run"] }).verificationGapsHint,
    ).toBeUndefined();
    expect(
      finalize("running", { status: "in_progress" }, { verification: ["未驗證"] }).verificationGapsHint,
    ).toBeUndefined();
    expect(finalize("none", undefined, { verification: ["未驗證"] }).verificationGapsHint).toBeUndefined();
    expect(
      finalize("counts", { status: "passed" }, { verification: ["120 passed, 0 skipped"] }).verificationGapsHint,
    ).toBeUndefined();
    expect(
      finalize("status-name", { status: "passed" }, { verification: ["Status stays not_run until a check runs."] })
        .verificationGapsHint,
    ).toBeUndefined();
  });

  it("evaluates the hint on a stored session record", () => {
    const { store, finalize } = setup();
    const id = finalize("direct", { status: "passed", gaps: ["x"] }, { nextSteps: [] }).session.id;
    const session = store.getSessionById(id)!;
    expect(findVerificationGapsHint(session)).toContain("nextSteps");
    expect(findVerificationGapsHint({ ...session, workSummary: undefined })).toContain("nextSteps");
    expect(findVerificationGapsHint({ ...session, verification: undefined })).toBeUndefined();
    // Nobody can tell whether a summary that cannot be read has next steps.
    expect(
      findVerificationGapsHint({ ...session, workSummary: undefined, unreadable: ["workSummary"] }),
    ).toBeUndefined();
  });

  it("counts passed sessions with gaps under passed and lists them as a risk and keeps start records out of the totals", () => {
    const { store, project, finalize } = setup();
    const partial = finalize("partial", { status: "passed", gaps: ["實機未測"] }).session.id;
    finalize("explicit-none", { status: "passed", gaps: [] });
    finalize("plain", { status: "passed" });
    finalize("failed-gaps", { status: "failed", gaps: ["後續未測"] });
    finalize("running", { status: "in_progress" });

    const report = store.getReport({ language: "zh-TW", period: "day", projectId: project.id });
    if (report.outcome !== "report") throw new Error("Expected report");
    expect(report.totals.verification).toEqual({ passed: 3, failed: 1, in_progress: 0, not_run: 0, not_supplied: 0 });
    expect(report.inProgress.total).toBe(1);
    expect(report.totals.passedWithGaps).toBe(1);
    const risk = report.risks.find((entry) => entry.label === "Verification 部分驗證");
    expect(risk?.sourceSessionIds).toEqual([partial]);
    expect(risk?.kind).toBe("verification");
    expect(report.projects[0]?.sessionCount).toBe(4);
  });

  it("marks only passed sessions that list gaps as partially verified in the timeline", () => {
    const { store, project, finalize } = setup();
    const partial = finalize("t-partial", { status: "passed", gaps: ["x"] }).session.id;
    const plain = finalize("t-plain", { status: "passed", gaps: [] }).session.id;
    const failed = finalize("t-failed", { status: "failed", gaps: ["x"] }).session.id;
    const today = new Date().toISOString().slice(0, 10);

    const result = store.getTimeline({ projectId: project.id, from: today, to: today });
    if (result.outcome !== "timeline") throw new Error("Expected timeline");
    const byId = (id: string) => result.sessions.find((session) => session.id === id);
    expect(byId(partial)?.partiallyVerified).toBe(true);
    expect(byId(plain)).not.toHaveProperty("partiallyVerified");
    expect(byId(failed)).not.toHaveProperty("partiallyVerified");
  });

  it("reports no sub-count or risk when no passed session lists gaps", () => {
    const { store, project, finalize } = setup();
    finalize("plain", { status: "passed" });
    const report = store.getReport({ language: "zh-TW", period: "day", projectId: project.id });
    if (report.outcome !== "report") throw new Error("Expected report");
    expect(report.totals.passedWithGaps).toBe(0);
    expect(report.risks.some((entry) => entry.label === "Verification 部分驗證")).toBe(false);
  });
});

describe("verification gaps hint on the recorded sentences (#528)", () => {
  function hintFor(text: string, placement: "summary" | "workSummary"): boolean {
    const session = {
      verification: { status: "passed", ...(placement === "summary" ? { summary: text } : {}) },
      ...(placement === "workSummary" ? { workSummary: { verification: [text], nextSteps: [] } } : {}),
    } as unknown as Parameters<typeof findVerificationGapsHint>[0]; // the hint reads only these two fields
    return findVerificationGapsHint(session) !== undefined;
  }

  function tally(set: GapCase["set"], placement: "summary" | "workSummary") {
    const total = { correct: 0, falseHints: 0, missed: 0 };
    for (const item of GAP_CASES.filter((entry) => entry.set === set)) {
      const hinted = hintFor(item.text, placement);
      if (hinted && item.expectHint) total.correct += 1;
      if (hinted && !item.expectHint) total.falseHints += 1;
      if (!hinted && item.expectHint) total.missed += 1;
    }
    return total;
  }

  it.each(["summary", "workSummary"] as const)("keeps the measured v1.7.0 counts for text in %s", (placement) => {
    expect(tally("dev", placement)).toEqual({ correct: 20, falseHints: 20, missed: 23 });
    expect(tally("holdout", placement)).toEqual({ correct: 10, falseHints: 19, missed: 10 });
  });
});
