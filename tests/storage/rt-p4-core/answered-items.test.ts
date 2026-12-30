// An item that left the list of its Session is closed by that list, which nobody said. Once a person was asked about it
// and kept it closed, somebody did: the next file is a question, or leaves it.
import { afterAll, describe, expect, it } from "vitest";
import { importAnswered } from "./chosen.js";
import { cleanup, fileOf, first, row, twin, type Pc } from "./world.js";

afterAll(cleanup);

const take = (to: Pc, file: ReturnType<typeof fileOf>) =>
  importAnswered(to, file, "newer-wins", () => "local").rows.map(({ table }) => table);

/** Each computer keeps its own answer to the same question; then A gives the Session another title. */
function answeredApart(close: (b: Pc, session: string, item: string) => void, status: "completed" | "pending") {
  const a = first("A");
  const b = twin(a, "B");
  const session = String(row(a, "sessions", "title = 'Title 0'").id);
  const item = String(row(a, "outstanding_items", "text = 'Measure the valve.'").id);
  close(b, session, item);
  a.store.updateOutstandingItemStatus(item, "completed", "web");
  if (status === "pending") a.store.updateOutstandingItemStatus(item, "pending", "web");
  const [ofA, ofB] = [fileOf(a), fileOf(b)];
  expect([take(b, ofA), take(a, ofB)]).toEqual([["outstanding_items"], ["outstanding_items"]]);
  const says = (pc: Pc) => row(pc, "outstanding_items", `id = '${item}'`).status;
  expect([says(a), says(b)]).toEqual([status, "not_needed"]);
  a.store.updateSessionTitle({ sessionId: session, title: "Title 1" });
  return { asked: take(b, fileOf(a)), says: says(b) };
}

describe.each(["completed", "pending"] as const)("an item kept closed here and %s there", (status) => {
  it("M: is not changed unasked where the list had closed it", () => {
    const leave = (b: Pc, sessionId: string) => {
      const result = b.store.updateSessionWorkSummary(
        {
          sessionId,
          idempotencyKey: "leave",
          mode: "patch",
          workSummary: { nextSteps: [] },
        } as never,
        "web",
      );
      if (result.outcome !== "work_summary_updated") throw new Error(JSON.stringify(result));
    };
    expect(answeredApart(leave, status)).toEqual({ asked: ["outstanding_items"], says: "not_needed" });
  });

  it("is not changed unasked where a person had closed it", () => {
    const close = (b: Pc, _: string, item: string) =>
      void b.store.updateOutstandingItemStatus(item, "not_needed", "web");
    expect(answeredApart(close, status)).toEqual({ asked: ["outstanding_items"], says: "not_needed" });
  });
});

/** #614: an item kept as not needed, whichever way it was closed, stays so until the other computer changes it again. */
describe.each(["its list", "a person"] as const)("an item that %s closed, and that was answered to stay so", (by) => {
  function kept() {
    const a = first("A");
    const session = String(row(a, "sessions", "title = 'Title 0'").id);
    const item = String(row(a, "outstanding_items", "text = 'Measure the valve.'").id);
    const b = twin(a, "B");
    if (by === "a person") a.store.updateOutstandingItemStatus(item, "not_needed", "web");
    else
      a.store.updateSessionWorkSummary(
        {
          sessionId: session,
          idempotencyKey: "leave",
          mode: "patch",
          workSummary: { nextSteps: [] },
        } as never,
        "web",
      );
    b.store.updateOutstandingItemStatus(item, "completed", "web");
    b.store.updateOutstandingItemStatus(item, "pending", "web");
    const file = fileOf(b);
    expect(take(a, file)).toEqual(["outstanding_items"]);
    const says = (pc: Pc) => row(pc, "outstanding_items", `id = '${item}'`).status;
    expect(says(a)).toBe("not_needed");
    return { a, b, item, file, says };
  }

  it("is not changed or asked of by the same file", () => {
    const { a, file } = kept();
    const stored = () => JSON.stringify({ ...fileOf(a).tables, projects: [] });
    const held = stored();
    for (let time = 0; time < 2; time += 1) {
      const { rows, result } = importAnswered(a, file, "newer-wins", () => "file");
      expect([rows, result.changed, stored()]).toEqual([[], false, held]);
    }
  });

  it("is asked of again where the other computer changed it without knowing the answer", () => {
    const { a, b, item, says } = kept();
    b.store.updateOutstandingItemStatus(item, "completed", "web");
    const { rows } = importAnswered(a, fileOf(b), "newer-wins", () => "file");
    expect([rows.map(({ table }) => table), says(a)]).toEqual([["outstanding_items"], "completed"]);
  });

  it("takes a change that was made knowing the answer, unasked", () => {
    const { a, b, item, says } = kept();
    expect([take(b, fileOf(a)), says(b)]).toEqual([[], "not_needed"]);
    b.store.updateOutstandingItemStatus(item, "completed", "web");
    expect([take(a, fileOf(b)), says(a)]).toEqual([[], "completed"]);
  });
});

/** Known: the question of the item is there only once the list of the file was taken, so it comes with the next import. */
it.each(["merge", "newer-wins"] as const)(
  "asks later of an item the list a person took leaves out, by %s",
  (strategy) => {
    const a = first("A");
    const b = twin(a, "B");
    const session = String(row(a, "sessions", "title = 'Title 0'").id);
    const list = (pc: Pc, nextSteps: string[]) =>
      pc.store.updateSessionWorkSummary(
        {
          ...{ sessionId: session, idempotencyKey: `list-${pc.name}`, mode: "patch", workSummary: { nextSteps } },
        } as never,
        "web",
      );
    list(b, ["Measure the valve.", "Oil it."]);
    b.store.updateOutstandingItemStatus(
      String(row(b, "outstanding_items", "text = 'Measure the valve.'").id),
      "completed",
      "web",
    );
    list(a, []);
    const file = fileOf(a);
    const status = () => row(b, "outstanding_items", "text = 'Measure the valve.'").status;
    const asked = () => {
      const { rows, result } = importAnswered(b, file, strategy, () => "file");
      return [rows.map(({ table }) => table), result.taken, status()];
    };
    expect(asked()).toEqual([["sessions"], { file: 1, local: 0, undecided: 1 }, "completed"]);
    expect(asked()).toEqual([["outstanding_items"], { file: 1, local: 0, undecided: 0 }, "not_needed"]);
    expect(asked()[0]).toEqual([]);
  },
);
