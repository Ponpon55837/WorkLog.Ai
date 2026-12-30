// Who made a decision, where an import that adds only new rows left it out. The backbone's model counts the Session as
// seen there and then loses the person's choice; the product does not.
import { afterAll, expect, it } from "vitest";
import { later, listed } from "./seven.js";
import { bring, cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);

const session = (pc: Pc) => row(pc, "sessions", "title = 'Title 0'");
const origins = (pc: Pc) =>
  (pc.db.prepare("SELECT origin FROM session_decisions").all() as Array<{ origin: string }>).map(
    ({ origin }) => origin,
  );
function decide(pc: Pc, decisions: ReadonlyArray<{ text: string; origin: string }>, idempotencyKey: string): void {
  later();
  pc.store.updateSessionWorkSummary(
    {
      sessionId: String(session(pc).id),
      idempotencyKey,
      mode: "patch",
      workSummary: { decisions },
    } as never,
    "web",
  );
  later();
}

it("does not count the Session as seen, so leaving the decision out is asked about", () => {
  const a = first("A");
  const c = twin(a, "C");
  decide(c, [{ text: "Keep it dry.", origin: "user_requested" }], "a person's");
  const before = session(a).vv;
  // The decision is told of with its Session: neither is taken here.
  expect(listed(bring(a, fileOf(c), "merge"))).toEqual(["sessions:newer_content", "session_decisions:newer_content"]);
  expect([session(a).vv, origins(a)]).toEqual([before, ["agent_autonomous"]]);
  decide(a, [], "left out");
  expect(listed(bring(c, fileOf(a)))).toEqual(["sessions:both_changed"]);
  expect(origins(c)).toEqual(["user_requested"]);
});
