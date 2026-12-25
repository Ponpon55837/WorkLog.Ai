import { describe, expect, it } from "vitest";
import type { ThreadMember, ThreadRow, ThreadWorkspace } from "@work-intelligence/core";
import { threadTimeline } from "../../../apps/web/src/utils/thread-timeline.js";

const main: ThreadWorkspace = { kind: "main" };
const tree: ThreadWorkspace = { kind: "worktree", name: "resume-upload" };
const unrecorded: ThreadWorkspace = { kind: "unrecorded" };

function member(id: string, workspace: ThreadWorkspace, day = 1): ThreadMember {
  return {
    sessionId: id,
    title: id,
    completedAt: new Date(2026, 0, day, 12).toISOString(),
    projectId: "p",
    projectName: "Project",
    verificationStatus: "passed",
    layer: 9,
    openItemCount: 0,
    pendingDecisionCount: 0,
    rejectedDecisionCount: 0,
    continuedByCount: 1,
    knowledgeCount: 0,
    workspace,
    alsoContinues: [],
  };
}

const rows = (...members: ThreadMember[]): ThreadRow[] => members.map((item) => ({ kind: "session", ...item }));
const none = new Map();
/** Each entry as one word, so the whole line reads in one assertion. */
function shape(line: ReturnType<typeof threadTimeline>): string[] {
  return line.entries.map((entry) => {
    if (entry.kind === "day") return "day";
    if (entry.kind === "move") return `move:${entry.name}`;
    if (entry.kind === "member") return `${entry.member.sessionId}${entry.worktree ? "*" : ""}`;
    return entry.kind;
  });
}

describe("threadTimeline", () => {
  it("prints a day only where it changes", () => {
    const line = threadTimeline(rows(member("a", main, 1), member("b", main, 1), member("c", main, 2)), none, false);
    expect(shape(line)).toEqual(["day", "a", "b", "day", "c"]);
  });

  it("writes a move only where the recorded folder differs from the one before", () => {
    const line = threadTimeline(
      rows(member("a", main), member("b", tree), member("c", tree), member("d", main)),
      none,
      false,
    );
    expect(shape(line)).toEqual(["day", "a", "move:resume-upload", "b*", "c*", "move:", "d"]);
    expect(line.wholeWorktree).toBe("");
  });

  it("neither moves the work nor colours the line for a member with nothing recorded", () => {
    const line = threadTimeline(rows(member("a", tree), member("b", unrecorded), member("c", tree)), none, false);
    expect(shape(line)).toEqual(["day", "move:resume-upload", "a*", "b", "c*"]);
  });

  it("says once that everything was done in one worktree", () => {
    const line = threadTimeline(rows(member("a", tree), member("b", tree)), none, false);
    expect(line.wholeWorktree).toBe("resume-upload");
    expect(shape(line)).toEqual(["day", "a*", "b*"]);
  });

  it("does not say so while members are hidden or the thread was not read whole", () => {
    const fold: ThreadRow = {
      kind: "fold",
      afterSessionId: "a",
      beforeSessionId: "d",
      count: 2,
      owedCount: 0,
      setbackCount: 0,
      lastAt: new Date(2026, 0, 1).toISOString(),
      allSmooth: true,
    };
    const around: ThreadRow[] = [...rows(member("a", tree)), fold, ...rows(member("d", tree))];
    expect(threadTimeline(around, none, false).wholeWorktree).toBe("");
    const partly = new Map([["a>d", { items: [member("b", tree)], hasMore: true }]]);
    expect(shape(threadTimeline(around, partly, false))).toContain("fold-more");
    expect(threadTimeline(around, partly, false).wholeWorktree).toBe("");
    const all = new Map([["a>d", { items: [member("b", tree), member("c", tree)], hasMore: false }]]);
    expect(threadTimeline(around, all, false).wholeWorktree).toBe("resume-upload");
    expect(threadTimeline(rows(member("a", tree)), none, true).wholeWorktree).toBe("");
  });
});
