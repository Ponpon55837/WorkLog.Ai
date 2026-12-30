// The same words, written on two computers, are two rows. Each rule of what an import does with them, by a history that
// goes wrong without it. Fictional data only.
import { afterAll, describe, expect, it } from "vitest";
import { importAnswered } from "./rt-p4-core/chosen.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./rt-p4-core/world.js";

afterAll(cleanup);

type Side = "file" | "local";
let sent = 0;

const session = (pc: Pc) => row(pc, "sessions", "title IN ('Title 0', 'Title of B')");
const sessionOf = (pc: Pc) => String(session(pc).id);

function write(pc: Pc, workSummary: { decisions?: object[]; nextSteps?: string[] }): void {
  const result = pc.store.updateSessionWorkSummary(
    {
      sessionId: sessionOf(pc),
      idempotencyKey: `write-${(sent += 1)}`,
      mode: "patch",
      workSummary,
    } as never,
    "web",
  );
  if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
}
const rename = (pc: Pc, title: string) => pc.store.updateSessionTitle({ sessionId: sessionOf(pc), title });
const decide = (pc: Pc, origin = "agent_autonomous") => write(pc, { decisions: [{ text: "Use steel.", origin }] });
const decision = (pc: Pc) => row(pc, "session_decisions", "retired_at IS NULL AND text = 'Use steel.'");
const item = (pc: Pc) => row(pc, "outstanding_items", "retired_at IS NULL AND text = 'Oil it.'");
const review = (pc: Pc, reviewStatus: "confirmed" | "rejected") =>
  pc.store.reviewSessionDecision({
    decisionId: String(decision(pc).id),
    projectRoot: pc.root,
    reviewStatus,
  } as never);
const take = (to: Pc, file: ReturnType<typeof fileOf>, side: Side) => {
  const { rows, result } = importAnswered(to, file, "newer-wins", () => side);
  return { asked: rows.map(({ table }) => table), rows, result };
};

function both(change: (pc: Pc) => void): [Pc, Pc] {
  const a = first("A");
  const b = twin(a, "B");
  for (const pc of [a, b]) change(pc);
  return [a, b];
}

describe("the same words on two computers, saying another state", () => {
  it("is asked about where only the file was made knowing the row here", () => {
    const [a, b] = both(decide);
    review(a, "confirmed");
    expect(take(b, fileOf(a), "local").asked).toEqual(["sessions"]);
    rename(b, "Title of B");
    expect(take(a, fileOf(b), "local").asked).toEqual(["sessions"]);
    // The answer is of the Session whole, though the file's was the newer one.
    expect([decision(a).review_status, session(a).title]).toEqual(["confirmed", "Title 0"]);
  });

  it.each(["confirmed", "nothing"])("is not asked again for the same file, which said %s", (there) => {
    const [a, b] = both(decide);
    review(a, "rejected");
    if (there === "confirmed") review(b, "confirmed");
    const file = fileOf(b);
    expect(take(a, file, "local").asked).toEqual(["sessions"]);
    const again = take(a, file, "local");
    expect([again.asked, again.result.changed]).toEqual([[], false]);
    expect(decision(a).review_status).toBe("rejected");
  });

  it.each(["file", "local"] as const)("takes the list, its makers and the row of one side: %s", (side) => {
    const [a, b] = both(() => undefined);
    decide(a);
    write(b, {
      decisions: [
        { text: "Ask first.", origin: "user_requested" },
        { text: "Use steel.", origin: "agent_autonomous" },
      ],
    });
    review(a, "confirmed");
    review(b, "rejected");
    const [mine, theirs] = [decision(a), decision(b)];
    const { asked, rows, result } = take(a, fileOf(b), side);
    expect(asked).toEqual(["sessions"]);
    expect(rows[0]!.fields).toEqual([
      { field: "decisions", local: "Use steel.\tconfirmed\tuser", file: "Ask first.\nUse steel.\trejected\tuser" },
    ]);
    expect(result.taken).toEqual({ file: 0, local: 0, undecided: 0, [side]: 1 });
    const chosen = side === "file" ? theirs : mine;
    expect(decision(a)).toMatchObject({
      id: chosen.id,
      review_status: chosen.review_status,
      position: chosen.position,
    });
  });

  it("asks once about an item completed on one of them, and keeps it completed", () => {
    const [a, b] = both((pc) => write(pc, { nextSteps: ["Oil it."] }));
    a.store.updateOutstandingItemStatus(String(item(a).id), "completed", "web");
    const { asked, rows } = take(b, fileOf(a), "file");
    expect(asked).toEqual(["sessions"]);
    expect(rows[0]!.fields).toEqual([{ field: "open_items", local: "Oil it.\tpending", file: "Oil it.\tcompleted" }]);
    expect(item(b)).toMatchObject({ id: item(a).id, status: "completed" });
    expect(take(a, fileOf(b), "local").asked).toEqual([]);
  });
});

/** Which of two IDs is the smaller is chance, so each history is played some times. */
const TIMES = 6;

describe("the same words on two computers, saying one state", () => {
  it("is not asked about, and both end with the smaller ID", () => {
    for (let time = 0; time < TIMES; time += 1) {
      const [a, b] = both(decide);
      const smaller = [decision(a).id, decision(b).id].sort()[0];
      const asked = [take(b, fileOf(a), "local").asked, take(a, fileOf(b), "local").asked];
      expect([...asked, decision(a).id, decision(b).id]).toEqual([[], [], smaller, smaller]);
    }
  });

  it("keeps the row that still says it once the copies of each ID are merged", () => {
    for (let time = 0; time < TIMES; time += 1) {
      const [a, b] = both((pc) => write(pc, { nextSteps: ["Oil it."] }));
      const c = twin(b, "C");
      c.store.updateOutstandingItemStatus(String(item(c).id), "completed", "web");
      write(c, { nextSteps: [] });
      take(a, fileOf(c), "local");
      const mine = item(a).id;
      expect(take(a, fileOf(b), "local").asked).toEqual([]);
      expect(item(a)).toMatchObject({ id: mine, status: "pending" });
    }
  });
});
