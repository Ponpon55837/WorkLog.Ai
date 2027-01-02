// The judge of the damaged cells is tried on answers of a thread made by hand: it takes the right one, and no other. Each
// wrong one is a fault of the product that `unreadableSessions` or the mark of the record beside it would hide.
import { describe, expect, it } from "vitest";
import { unsaid } from "../helpers/damaged-cell-told.js";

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
const marked = { ...member(BAD, "not_supplied", 1), unreadable: ["verification"] };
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

  it("takes a page that moved on by as many things as there are more, if it says why, and no other", () => {
    const fence = thing("session-1", "outstanding", "Mend the fence");
    const shed = thing("session-3", "outstanding", "Paint the shed");
    const item = thing(BAD, "verification", "unreadable");
    const told = { unreadableSessions: 1 };
    const page = (total: number, ...items: readonly object[]) => ({ outcome: "thread_owed_page", total, items });
    const judged = (before: object, said: object) => unsaid(before, said, "sessions.verification_json", BAD);
    expect(judged(page(2, fence), { ...page(3, item), ...told })).toEqual([]);
    const gone = [".items[] (gone)"];
    expect(judged(page(2, fence), page(3, thing(BAD, "outstanding", "Water it")))).toEqual([".total", ...gone]);
    expect(judged(page(2, fence), { ...page(2, item), ...told })).toEqual(gone);
    expect(judged(page(2, fence), { ...page(1, item), ...told })).toEqual(gone);
    const two = [item, thing(BAD, "outstanding", "Water it")];
    expect(judged(page(3, fence, shed), { ...page(4, ...two), ...told })).toEqual(gone);
    expect(judged(page(3, fence, shed), { ...page(5, ...two), ...told })).not.toContain(gone[0]);
  });

  it.each([
    ["one Session too many in the thread", thread({ sessionCount: 4 }), ".thread.sessionCount"],
    ["more owed than the Sessions nobody can read", thread({ owedCount: 4 }), ".thread.owedCount"],
    [
      "the verification told as failed, beside its mark",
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
});
