import { rmSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { FinalizeSessionInput, VerificationStatus } from "../../packages/core/src/index.js";
import { withReadProbe } from "../../packages/storage/src/query/read-probe.js";
import { WorkIntelligenceStore } from "../../packages/storage/src/store.js";
import { buildProjections, builtBeforeReads } from "../helpers/build-projections.js";
import { makeTemporaryDirectory } from "../helpers/temporary-directory.js";

const stores: WorkIntelligenceStore[] = [];
const tempDirs: string[] = [];

afterEach(() => {
  for (const store of stores.splice(0)) store.close();
  for (const directory of tempDirs.splice(0)) rmSync(directory, { recursive: true, force: true });
});

function setup() {
  const root = makeTemporaryDirectory("work-intelligence-hotspots-");
  tempDirs.push(root);
  const store = builtBeforeReads(new WorkIntelligenceStore(":memory:"));
  stores.push(store);
  const project = store.addProject("Apiary", root);
  store.updateProject(project.id, { status: "tracked" });
  let day = 0;
  const finalize = (
    key: string,
    changedFiles: string[],
    status: VerificationStatus = "passed",
    overrides: Partial<FinalizeSessionInput> = {},
  ) => {
    day += 1;
    const result = store.finalizeSession({
      projectRoot: root,
      idempotencyKey: key,
      title: `Session ${key}`,
      summary: `${key} summary.`,
      workSummary: { outcomes: [], scope: [], decisions: [], verification: [], nextSteps: [] },
      changedFiles,
      verification: { status },
      completedAt: new Date(Date.UTC(2026, 0, day, 12)).toISOString(),
      ...overrides,
    });
    if (result.outcome !== "finalized") throw new Error("Expected finalize");
    return result.session.id;
  };
  return { store, root, project, finalize };
}

describe("hotspots", () => {
  it("ranks files by Sessions that changed them, with failure counts and the newest five Sessions", () => {
    const { store, root, finalize } = setup();
    const ids = [
      finalize("a", ["src/hive/frames.ts", "src/hive/queen.ts"], "failed"),
      finalize("b", ["src/hive/frames.ts"], "not_run"),
      finalize("c", [join(root, "src/hive/frames.ts")]),
      finalize("d", ["src/hive/frames.ts", "README.md"]),
      finalize("e", ["src/hive/frames.ts"]),
      finalize("f", ["src/hive/frames.ts"], "failed"),
    ];
    const voided = finalize("voided", ["src/hive/queen.ts"]);
    store.setSessionVoid({ sessionId: voided, voided: true, reason: "Recorded by mistake." });
    // More than 20 changed files marks a polluted worktree; it must not count.
    finalize(
      "polluted",
      Array.from({ length: 25 }, (_, index) => `src/noise/file-${index}.ts`).concat("src/hive/queen.ts"),
    );

    const result = store.getHotspots({ projectRoot: root });
    if (result.outcome !== "hotspots") throw new Error("Expected hotspots");
    expect(result.items.map((item) => [item.path, item.sessionCount])).toEqual([
      ["src/hive/frames.ts", 6],
      ["src/hive/queen.ts", 1],
      ["README.md", 1],
    ]);
    const [frames] = result.items;
    expect(frames).toMatchObject({ failedCount: 2, notRunCount: 1, projectName: "Apiary" });
    expect(frames?.recentSessions.map((session) => session.id)).toEqual([ids[5], ids[4], ids[3], ids[2], ids[1]]);
    expect(frames?.recentSessions[0]?.verificationStatus).toBe("failed");
  });

  it("groups by directory, filters by date, and limits the result", () => {
    const { store, root, finalize } = setup();
    finalize("a", ["src/hive/frames.ts", "src/hive/queen.ts"]);
    finalize("b", ["src/orchard/trees.ts"]);
    finalize("c", ["src/hive/smoker.ts", "LICENSE"]);

    const byDirectory = store.getHotspots({ projectRoot: root, groupBy: "directory" });
    expect(
      byDirectory.outcome === "hotspots" && byDirectory.items.map((item) => [item.path, item.sessionCount]),
    ).toEqual([
      ["src/hive", 2],
      [".", 1],
      ["src/orchard", 1],
    ]);
    const ranged = store.getHotspots({ projectRoot: root, from: "2026-01-02", to: "2026-01-02" });
    expect(ranged.outcome === "hotspots" && ranged.items.map((item) => item.path)).toEqual(["src/orchard/trees.ts"]);
    const limited = store.getHotspots({ projectRoot: root, limit: 1 });
    expect(limited.outcome === "hotspots" && limited.items).toHaveLength(1);
  });

  it("warns in the Agent context when a path was changed often in the last 30 days", () => {
    const { store, root, finalize } = setup();
    const recent = (key: string, status: VerificationStatus) =>
      finalize(key, ["src/hive/frames.ts"], status, { completedAt: new Date().toISOString() });
    recent("r1", "failed");
    recent("r2", "passed");
    recent("r3", "not_run");
    finalize("old", ["src/hive/queen.ts"]);

    const context = store.getContext(root, {
      task: "adjust frames",
      paths: ["src/hive/frames.ts", "src/hive/queen.ts"],
    });
    expect(context.outcome === "context" && context.relevant?.hotspots).toEqual([
      { path: "src/hive/frames.ts", days: 30, sessionCount: 3, failedCount: 1, notRunCount: 1, totalSessions: 3 },
      { path: "src/hive/queen.ts", days: 30, sessionCount: 0, failedCount: 0, notRunCount: 0, totalSessions: 1 },
    ]);
  });

  it("hints only the first three requested paths below the 30-day floor and points to their full history", () => {
    const { store, root, finalize } = setup();
    const files = ["src/hive/a.ts", "src/hive/b.ts", "src/hive/c.ts", "src/hive/d.ts"];
    for (let index = 0; index < 7; index += 1) finalize(`old-${index}`, files);

    const context = store.getContext(root, { paths: [...files, "src/hive/never.ts"] });
    if (context.outcome !== "context") throw new Error("Expected context");
    expect(context.relevant?.hotspots?.map((hint) => [hint.path, hint.sessionCount, hint.totalSessions])).toEqual([
      ["src/hive/a.ts", 0, 7],
      ["src/hive/b.ts", 0, 7],
      ["src/hive/c.ts", 0, 7],
    ]);
    // Seven Sessions changed the files but context shows at most five.
    expect(context.relevant?.fileHistoryReadWith).toBe("work_get_file_history");
  });

  it("adds files changed by at least two of the period's Sessions to the report risks", () => {
    const { store, project, finalize } = setup();
    const first = finalize("a", ["src/hive/frames.ts"], "failed");
    const second = finalize("b", ["src/hive/frames.ts", "src/hive/queen.ts"], "not_run");

    const report = store.getReport({
      language: "zh-TW",
      period: "month",
      from: "2026-01-01",
      to: "2026-01-31",
      projectId: project.id,
    });
    if (report.outcome !== "report") throw new Error("Expected report");
    expect(report.risks.filter((risk) => risk.kind === "hotspot")).toEqual([
      {
        kind: "hotspot",
        label: "常改的檔案：src/hive/frames.ts",
        detail: "本期 2 筆 Session 修改，其中 1 筆驗證失敗，1 筆未執行驗證。",
        sourceSessionCount: 2,
        sourceSessionIds: [second, first],
      },
    ]);
  });

  it("lists a path shared by two projects that tie on every sort key once per project, the same group first (#657)", () => {
    const { store, root, finalize } = setup();
    const other = makeTemporaryDirectory("work-intelligence-hotspots-");
    tempDirs.push(other);
    const bramble = store.addProject("Bramble", other).id;
    store.updateProject(bramble, { status: "tracked" });
    for (const [owner, prefix] of [
      [root, "a"],
      [other, "b"],
    ] as const) {
      for (const hour of [9, 10, 11]) {
        finalize(`${prefix}-${hour}`, ["src/tie/shared.ts"], "passed", {
          projectRoot: owner,
          completedAt: new Date(Date.UTC(2026, 1, 1, hour)).toISOString(),
        });
      }
    }
    for (const groupBy of ["file", "directory"] as const) {
      const result = store.getHotspots({ groupBy, limit: 20 });
      if (result.outcome !== "hotspots") throw new Error("Expected hotspots");
      const ids = result.items.map((item) => item.projectId);
      expect(ids).toEqual([...ids].sort());
      expect(result.items).toHaveLength(2);
      for (const item of result.items) {
        expect(item.sessionCount).toBe(3);
        expect(item.projectName).toBe(item.projectId === bramble ? "Bramble" : "Apiary");
        const times = item.recentSessions.map((session) => session.completedAt);
        expect(times).toEqual([...times].sort().reverse());
        expect(times).toHaveLength(3);
      }
      const first = store.getHotspots({ groupBy, limit: 1 });
      const again = store.getHotspots({ groupBy, limit: 1 });
      if (first.outcome !== "hotspots" || again.outcome !== "hotspots") throw new Error("Expected hotspots");
      expect(first.items).toHaveLength(1);
      expect(first.items[0]?.projectId).toBe(again.items[0]?.projectId);
      expect(first.items[0]?.projectId).toBe(result.items[0]?.projectId);
    }
  });

  it("skips projects that are not tracked", () => {
    const { store, root, project } = setup();
    store.updateProject(project.id, { status: "paused" });
    expect(store.getHotspots({ projectRoot: root })).toMatchObject({ outcome: "skipped" });
    expect(store.getHotspots({})).toMatchObject({ outcome: "hotspots", items: [] });
  });

  it("reads of a period's other projects nothing but that they are there", () => {
    const { store, finalize } = setup();
    finalize("a", ["src/hive/frames.ts"]);
    const read = () => {
      buildProjections(store);
      const query = { from: "2026-01-01", to: "2026-01-31" };
      return withReadProbe(store.databaseHandle, () => WorkIntelligenceStore.prototype.getHotspots.call(store, query));
    };
    const alone = read();
    for (let index = 0; index < 30; index += 1) {
      const root = makeTemporaryDirectory("work-intelligence-hotspots-");
      tempDirs.push(root);
      store.updateProject(store.addProject(`Other ${index}`, root).id, { status: "tracked" });
    }
    const among = read();
    expect(among.value).toMatchObject({ outcome: "hotspots", items: [{ projectName: "Apiary" }] });
    expect([among.totals.executions, among.totals.rows]).toEqual([alone.totals.executions, alone.totals.rows]);
  });
});
