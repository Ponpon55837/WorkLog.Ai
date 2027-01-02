// The six verification buckets on every surface that counts or labels them, for 1,000 random groups of Sessions whose
// stored verification is of every shape. The truth is worked out from what each group was written as, not by parsing
// the stored text or by calling the product.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { SESSION_PATHS } from "../../packages/storage/src/projector/session-paths.js";
import { run } from "../helpers/projector-toy.js";
import { closeStore, openStore, settle, type Opened } from "../helpers/session-paths-world.js";

const GROUPS = 1_000;
const STATES = ["passed", "partial", "failed", "in_progress", "not_run", "not_supplied"] as const;
type State = (typeof STATES)[number];
interface Written {
  json: string | null;
  state: State;
  gaps: string[];
  /** Stored, and of no status anyone can read: the report counts it apart. */
  unreadable: boolean;
  /** Its status says the work goes on: the report then lists it as open, also when the rest of it is unreadable. */
  open: boolean;
}

const stored = ({ state, unreadable }: Written) => (unreadable ? "unreadable" : state);

const open: Opened[] = [];
afterEach(() => {
  for (const opened of open.splice(0)) closeStore(opened);
});

let seed = 20_261;
const next = (n: number) => (seed = (seed * 48_271) % 2_147_483_647) % n;
const pick = <Value>(values: readonly Value[]): Value => values[next(values.length)]!;

const BROKEN = ["{", '{"status":"passed"', "passed", "", '{"status":"failed",}'];
const NOT_OBJECTS = ["[1]", '["passed"]', '"passed"', "5", "null"];
const STATUSES = [
  "passed",
  "passed",
  "passed",
  "failed",
  "failed",
  "in_progress",
  "not_run",
  "partial",
  "odd",
  5,
  null,
];
const GAPS = [
  [],
  ["A gap."],
  ["A gap.", "Another."],
  [""],
  ["  "],
  [1],
  ["Read me.", 2, null],
  5,
  true,
  "text",
  {},
  null,
];

/** One stored value and what it means: of a repeated key the database reads the first. */
function written(): Written {
  const unreadable = (json: string | null): Written => ({
    json,
    state: "not_supplied",
    gaps: [],
    unreadable: json !== null && json !== "" && json !== "null",
    open: false,
  });
  const shape = next(12);
  if (shape === 0) return unreadable(null);
  if (shape === 1) return unreadable(pick(BROKEN));
  if (shape === 2) return unreadable(pick(NOT_OBJECTS));
  const pairs: Array<[string, unknown]> = [];
  if (next(10)) pairs.push(["status", pick(STATUSES)]);
  if (next(4)) pairs.push(["gaps", pick(GAPS)]);
  if (next(8) === 0) pairs.push(["status", pick(STATUSES)]);
  if (next(8) === 0) pairs.push(["gaps", pick(GAPS)]);
  if (next(2)) pairs.unshift(["summary", "Fictional."]);
  const first = (name: string) => pairs.find(([key]) => key === name)?.[1];
  const status = first("status");
  const list = first("gaps");
  const state: State =
    status === "passed"
      ? Array.isArray(list) && list.length > 0
        ? "partial"
        : "passed"
      : status === "failed" || status === "in_progress" || status === "not_run"
        ? status
        : "not_supplied";
  const isGapList =
    list === undefined || list === null || (Array.isArray(list) && list.every((gap) => typeof gap === "string"));
  const json = `{${pairs.map(([key, value]) => `"${key}":${JSON.stringify(value)}`).join(",")}}`;
  // One part of another shape makes the whole verification one nobody can read, which no state claims.
  if (state === "not_supplied" || !isGapList) return unreadable(json);
  return {
    json,
    state,
    gaps: (list ?? []).filter((gap) => gap.trim() !== ""),
    unreadable: false,
    open: state === "in_progress",
  };
}

describe("the verification buckets of every surface", () => {
  it(`add up to the stored rows in ${GROUPS} random groups`, () => {
    const opened = openStore();
    open.push(opened);
    const { store, db, directory } = opened;
    const groups = Array.from({ length: GROUPS }, (_, group) => {
      const root = join(directory, `p${group}`);
      mkdirSync(root);
      const project = store.addProject(`p${group}`, root);
      store.updateProject(project.id, { status: "tracked" });
      const sessions: Array<Written & { id: string }> = [];
      let previous = "";
      for (let index = 0; index < 1 + next(6); index += 1) {
        const result = store.finalizeSession({
          projectRoot: root,
          idempotencyKey: `g${group}-${index}`,
          title: `Session ${group}-${index}`,
          summary: "Synthetic.",
          changedFiles: ["src/a.ts"],
          completedAt: new Date(Date.UTC(2026, 0, 12, 1, index)).toISOString(),
          verification: { status: "passed" },
        });
        if (result.outcome !== "finalized") throw new Error("Expected finalize");
        const { id } = result.session;
        const value = written();
        run(db, "UPDATE sessions SET verification_json = ? WHERE id = ?", value.json, id);
        if (previous)
          store.linkSessions(
            { sessionId: id, relatedSessionId: previous, relation: "continues", linked: true },
            "agent",
          );
        previous = id;
        sessions.push({ ...value, id });
      }
      return { id: project.id, sessions };
    });
    settle(db, SESSION_PATHS);

    const seen = new Map<State, number>();
    let gapsSeen = 0;
    let threads = 0;
    for (const [group, { id: projectId, sessions }] of groups.entries()) {
      const count = (state: State) => sessions.filter((session) => session.state === state).length;
      const [passed, partial, failed, inProgress, notRun, notSupplied] = STATES.map(count) as number[];
      const total = sessions.length;
      for (const session of sessions) seen.set(session.state, (seen.get(session.state) ?? 0) + 1);
      const where = `group ${group}: ${sessions.map((session) => session.json).join(" ")}`;

      const timeline = store.getTimeline({
        projectId,
        from: "2026-01-12",
        to: "2026-01-18",
        timeZone: "UTC",
        limit: 1,
      });
      if (timeline.outcome !== "timeline") throw new Error(timeline.outcome);
      const days = timeline.totals!.days;
      const sum = (read: (day: (typeof days)[number]) => number) => days.reduce((all, day) => all + read(day), 0);
      const timelineCounts = {
        total: sum((day) => day.sessions),
        passed: sum((day) => day.passed),
        partial: sum((day) => day.partial),
        failed: sum((day) => day.failed),
        inProgress: sum((day) => day.inProgress ?? 0),
        neverRunOrUnsaid: sum((day) => day.sessions - day.passed - day.failed - (day.inProgress ?? 0)),
      };
      expect(timelineCounts, where).toEqual({
        total,
        passed: passed! + partial!,
        partial,
        failed,
        inProgress,
        neverRunOrUnsaid: notRun! + notSupplied!,
      });

      const hotspots = store.getHotspots({ projectId, from: "2026-01-01", timeZone: "UTC" });
      if (hotspots.outcome !== "hotspots") throw new Error(hotspots.outcome);
      expect(
        hotspots.items.map((item) => [
          item.sessionCount,
          item.passedCount,
          item.partialCount,
          item.failedCount,
          item.notRunCount,
        ]),
        where,
      ).toEqual([[total, passed, partial, failed, notRun]]);
      const allTime = store.getHotspots({ projectId, timeZone: "UTC" });
      if (allTime.outcome !== "hotspots") throw new Error(allTime.outcome);
      expect(
        allTime.items.map((item) => [item.sessionCount, item.failedCount, item.notRunCount]),
        where,
      ).toEqual([[total, failed, notRun]]);

      const report = store.getReport({
        language: "zh-TW",
        period: "week",
        date: "2026-01-14",
        timeZone: "UTC",
        projectId,
      });
      if (report.outcome !== "report") throw new Error(report.outcome);
      const { verification, passedWithGaps, sessions: finished, unreadableSessions } = report.totals;
      const readable = (state: State) =>
        sessions.filter((session) => session.state === state && !session.unreadable).length;
      const unread = sessions.filter((session) => session.unreadable).length;
      const running = sessions.filter((session) => session.open).length;
      expect(
        {
          finished,
          passedWithGaps,
          ...verification,
          open: report.inProgress.total,
          unread: unreadableSessions?.verification ?? 0,
        },
        where,
      ).toEqual({
        finished: total - running,
        passedWithGaps: readable("partial"),
        passed: readable("passed") + readable("partial"),
        failed: readable("failed"),
        in_progress: 0,
        not_run: readable("not_run"),
        not_supplied: readable("not_supplied"),
        unread,
        open: running,
      });

      if (total > 1) {
        threads += 1;
        const thread = store.getThread(sessions[0]!.id);
        if (thread.outcome !== "thread") throw new Error(thread.outcome);
        expect(
          thread.thread.rows.map((row) => (row.kind === "session" ? [row.sessionId, row.verificationStatus] : row)),
          where,
        ).toEqual(sessions.map((session) => [session.id, stored(session)]));
        const latest = sessions.at(-1)!;
        gapsSeen += latest.gaps.length;
        expect(
          thread.owed.items.filter((item) => item.kind === "gap").map((item) => [item.sessionId, item.text]),
          where,
        ).toEqual(latest.gaps.map((gap) => [latest.id, gap]));
      }

      const graph = store.getGraph({ projectId });
      if (graph.outcome !== "graph") throw new Error(graph.outcome);
      expect(
        new Map(
          graph.nodes
            .filter((node) => node.kind === "session")
            .map((node) => [node.sessionId, node.metadata?.verification]),
        ),
        where,
      ).toEqual(new Map(sessions.map((session) => [session.id, stored(session)])));
    }
    for (const state of STATES) expect(seen.get(state) ?? 0, state).toBeGreaterThan(50);
    expect(gapsSeen).toBeGreaterThan(50);
    expect(threads).toBeGreaterThan(500);
  }, 600_000);
});
