// The judge of the damaged cells is tried on answers of a thread made by hand: it takes the right one, and no other. Each
// wrong one is a fault of the product that `unreadableSessions` or the mark of the record beside it would hide.
import { describe, expect, it } from "vitest";
import { saidTwice, unsaid } from "../helpers/damaged-cell-told.js";

const BAD = "session-2";
const thing = (sessionId: string, kind: string, text: string) => ({ sessionId, title: "Pruned", kind, text });
const member = (sessionId: string, verificationStatus: string, openItemCount: number) => ({
  ...{ kind: "session", sessionId, verificationStatus, openItemCount },
});

const counts = { sessionCount: 3, voidedCount: 0, owedCount: 2 };
const whole = {
  outcome: "thread",
  thread: {
    ...counts,
    latestSessionId: "session-3",
    rows: [member("session-1", "passed", 1), member(BAD, "passed", 1), member("session-3", "passed", 0)],
  },
  owed: { items: [thing(BAD, "outstanding", "Water it"), thing("session-1", "outstanding", "Mend the fence")] },
};
const marked = member(BAD, "unreadable", 1);
const right = {
  ...whole,
  thread: {
    ...whole.thread,
    owedCount: 3,
    unreadableSessions: 1,
    rows: [whole.thread.rows[0], marked, whole.thread.rows[2]],
  },
  owed: { items: [thing(BAD, "verification", "unreadable"), ...whole.owed.items] },
};
const thread = (changes: Readonly<Record<string, unknown>>) => ({ ...right, thread: { ...right.thread, ...changes } });
const owed = (items: readonly unknown[]) => ({ ...right, owed: { items } });
const places = (said: unknown) => unsaid(whole, said, "sessions.verification_json", BAD);

describe("the judge of an answer beside a bad text", () => {
  it("takes one that says which Session nobody can read, and counts it as owed", () => {
    expect(places(right)).toEqual([]);
  });

  it("takes a page that moved on for one thing more, and none that lacks another under the same total", () => {
    const page = (total: number, item: object) => ({ outcome: "thread_owed_page", total, items: [item] });
    const before = page(2, thing("session-1", "outstanding", "Mend the fence"));
    const item = thing(BAD, "verification", "unreadable");
    const told = { unreadableSessions: 1 };
    const judged = (total: number) =>
      unsaid(before, { ...page(total, item), ...told }, "sessions.verification_json", BAD);
    expect(judged(3)).toEqual([]);
    expect(judged(2)).toEqual([".items[] (gone)"]);
  });

  it.each([
    ["one Session too many in the thread", thread({ sessionCount: 4 }), ".thread.sessionCount"],
    ["more owed than the Sessions nobody can read", thread({ owedCount: 4 }), ".thread.owedCount"],
    [
      "the verification told as failed",
      thread({ rows: [right.thread.rows[0], { ...marked, verificationStatus: "failed" }, right.thread.rows[2]] }),
      ".thread.rows[].verificationStatus",
    ],
    [
      "the verification owed as a failed one",
      owed([thing(BAD, "verification", "failed"), ...whole.owed.items]),
      ".owed.items[] (new)",
    ],
    ["what another Session owes left out", owed(right.owed.items.slice(0, 2)), ".owed.items[] (gone)"],
    ["no number of those nobody can read", thread({ unreadableSessions: undefined }), ".thread.owedCount"],
  ])("finds %s", (_, said, place) => {
    expect(places(said)).toEqual([place]);
  });

  it("finds a state beside the mark that says nobody can read it, and takes one of another record", () => {
    const beside = (verificationStatus: string) => ({
      sessions: [{ ...member(BAD, verificationStatus, 1), unreadable: ["verification", "tags"] }],
    });
    expect(saidTwice(beside("not_supplied"), true)).toEqual([".sessions[].verificationStatus"]);
    expect(saidTwice(beside("unreadable"), true)).toEqual([".sessions[].verificationStatus"]);
    expect(saidTwice(beside("passed"), true)).toEqual([]);
    expect(saidTwice(right, true)).toEqual([]);
  });

  it("finds a number or an empty list beside the mark of a list of files, but not in the whole record of REST", () => {
    const unreadable = ["changedFiles", "changedFileChanges"];
    const row = { id: BAD, changedFilesCount: 0, unreadable };
    const record = { id: BAD, executionStatus: "completed", changedFiles: [], changedFileChanges: [], unreadable };
    expect(saidTwice({ rows: [row, { metadata: { changedFilesCount: 0 }, unreadable }] }, true)).toEqual([
      ".rows[].changedFilesCount",
    ]);
    expect(saidTwice({ session: record }, false)).toEqual([".session.changedFiles", ".session.changedFileChanges"]);
    expect(saidTwice({ session: record }, true)).toEqual([]);
    expect(saidTwice({ id: BAD, changedFiles: ["a.ts"], unreadable }, false)).toEqual([]);
  });
});
