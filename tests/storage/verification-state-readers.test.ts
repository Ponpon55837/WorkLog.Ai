// Every reader that asks a stored verification for its state uses one expression (`verificationStateSql`): a text that
// is not JSON reads as not supplied there, a report counts it apart, and no read fails on it.
import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadUncoveredBacklogSessions } from "../../packages/storage/src/knowledge-candidate-backlog.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const directories: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of directories.splice(0)) rmSync(directory, { recursive: true, force: true });
});

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=Fictional", "-c", "user.email=fictional@example.invalid", ...args], {
    cwd,
    stdio: "ignore",
  });

const BROKEN = ["{broken", "", "{status:'passed'}", '{"status":"in_progress"'];

function setup() {
  const root = makeTemporaryDirectory("work-intelligence-states-");
  directories.push(root);
  git(root, "init", "-q");
  git(root, "config", "commit.gpgsign", "false");
  mkdirSync(join(root, "src"));
  writeFileSync(join(root, "src/a.ts"), "export const a = 0;\n");
  git(root, "add", ".");
  git(root, "commit", "-q", "-m", "initial");
  const store = new WorkIntelligenceStore(":memory:");
  stores.push(store);
  const project = store.addProject("States", root);
  store.updateProject(project.id, { status: "tracked" });
  const finalize = (key: string, completedAt: string) => {
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: key,
      summary: `${key} summary.`,
      completedAt,
      changedFiles: ["src/a.ts"],
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: ["next"] },
      verification: { status: "passed" },
    });
    if (result.outcome !== "finalized") throw new Error(`Could not finalize ${key}.`);
    return result.session.id;
  };
  return { root, store, project, finalize };
}

describe.each(BROKEN)("a stored verification that is not JSON: %j", (text) => {
  it("is no known state, and no read fails on it", () => {
    const { root, store, project, finalize } = setup();
    const first = finalize("first", "2026-03-02T00:00:00.000Z");
    const second = finalize("second", "2026-03-03T00:00:00.000Z");
    store.linkSessions({ sessionId: second, relatedSessionId: first, relation: "continues", linked: true }, "agent");
    store.databaseHandle.prepare("UPDATE sessions SET verification_json = ?").run(text);

    const timeline = store.getTimeline({ from: "2026-03-01", to: "2026-03-31" });
    if (timeline.outcome !== "timeline") throw new Error("Expected a timeline");
    expect(timeline.sessions.map(({ verificationStatus }) => verificationStatus)).toEqual([
      text === "" ? "not_supplied" : "unreadable",
      text === "" ? "not_supplied" : "unreadable",
    ]);
    expect(timeline.totals?.days.map(({ passed, failed }) => [passed, failed])).toEqual([
      [0, 0],
      [0, 0],
    ]);
    expect(store.listSessions({ projectId: project.id }).map(({ id }) => id)).toEqual([second, first]);
    const report = store.getReport({ language: "zh-TW", period: "month", date: "2026-03-15" });
    if (report.outcome !== "report") throw new Error("Expected a report");
    expect(report.totals.verification.not_supplied).toBe(text === "" ? 2 : 0);
    expect(report.totals.unreadableSessions).toEqual(text === "" ? undefined : { verification: 2 });
    expect(store.getThread(second).outcome).toBe("thread");
    expect(store.listThreads()).toMatchObject({ items: [expect.anything()] });
    expect(() => loadUncoveredBacklogSessions(store.databaseHandle)).not.toThrow();
    expect(() => store.getKnowledgePageContext({ projectRoot: root, slug: "architecture" })).not.toThrow();
    // The key of a stored Session: both plans read its state to tell whether it is still in progress.
    const request = {
      projectRoot: root,
      idempotencyKey: "first",
      title: "first",
      summary: "first summary.",
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles: [],
      baselineChangedFiles: ["src/a.ts"],
      verification: { status: "in_progress" as const },
    };
    expect(() => store.prepareChangedFileObservation(request)).not.toThrow();
    expect(() => store.prepareBaselineFingerprint(request)).not.toThrow();
  });
});
