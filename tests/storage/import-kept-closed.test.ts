// An item its list had closed, and that a person chose to keep closed in an import, says that a person decided it
// (#745): one event of theirs, the same on every computer that made the choice.
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import type { ImportSide, ImportTake, OutstandingItemClosedBy } from "../../packages/core/src/index.js";
import { importAnswered } from "./rt-p4-core/chosen.js";
import { blank, cleanup, fileOf, finalize, first, reopened, row, twin, type Pc } from "./rt-p4-core/world.js";

afterAll(cleanup);

const STEP = "Measure the valve.";
const CLOSED = "not_needed";
let [a, b, item, session] = [undefined as unknown as Pc, undefined as unknown as Pc, "", ""];

/** The Agent takes the step off its list on A; on B a person opened it again after they had closed it. */
function changedApart() {
  const left = a.store.updateSessionWorkSummary(
    { sessionId: session, idempotencyKey: "leave", mode: "patch", workSummary: { nextSteps: [] } },
    "agent",
  );
  if (left.outcome !== "work_summary_updated") throw new Error(left.outcome);
  b.store.updateOutstandingItemStatus(item, "completed", "web");
  b.store.updateOutstandingItemStatus(item, "pending", "web");
}
beforeEach(() => {
  a = first("A");
  item = String(row(a, "outstanding_items", `text = '${STEP}'`).id);
  session = String(row(a, "sessions", "title = 'Title 0'").id);
  b = twin(a, "B");
});

const take = (to: Pc, file: ReturnType<typeof fileOf>, side: ImportTake) => {
  const { rows, result } = importAnswered(to, file, "newer-wins", () => side as ImportSide);
  return { asked: rows.map(({ table }) => table), result };
};
const events = (pc: Pc) =>
  pc.db.prepare("SELECT * FROM outstanding_item_events WHERE item_id = ? ORDER BY created_at, id").all(item);
/** The kinds of closing the item is found under, with what the list says of it. */
function closing(pc: Pc) {
  const kinds: OutstandingItemClosedBy[] = ["source_session", "user", "later_session", "unknown"];
  const found = kinds.flatMap((closedBy) => {
    const page = pc.store.listOutstandingItems({ projectId: pc.projectId, status: "not_needed", closedBy: [closedBy] });
    if (page.outcome !== "outstanding_items") throw new Error(page.outcome);
    return page.items.filter(({ id }) => id === item).map((shown) => [closedBy, shown.closedBy]);
  });
  return found.flat();
}

describe("an item its list closed, where the other computer has it open", () => {
  it("was closed by the person who keeps the copy here closed", () => {
    changedApart();
    const [before, file] = [events(a), fileOf(b)];
    const theirs = events(b).length - 1;
    expect(closing(a)).toEqual(["source_session", "source_session"]);
    const { asked, result } = take(a, file, "local");
    expect(asked).toEqual(["outstanding_items"]);
    expect(closing(a)).toEqual(["user", "user"]);
    // Beside the events the file brings there is one: nobody's Session, and at the time the row now has.
    expect(events(a)).toHaveLength(before.length + theirs + 1);
    expect(result.additions.outstanding_item_events).toBe(theirs + 1);
    const { updated_at } = row(a, "outstanding_items", `id = '${item}'`);
    expect(events(a).filter(({ created_at }) => created_at === updated_at)).toMatchObject([
      { from_status: "not_needed", to_status: "not_needed", source: "web", actor_session_id: null },
    ]);
  });

  it("was closed by the person who takes the closed copy of the file, also under another project ID", () => {
    changedApart();
    const file = fileOf(a);
    expect(take(b, file, "file").asked).toEqual(["outstanding_items"]);
    expect(closing(b)).toEqual(["user", "user"]);
    expect(take(a, fileOf(b), "file")).toMatchObject({ asked: [] });
    expect(events(a)).toEqual(events(b));

    const c = blank("C");
    c.projectId = c.store.addProject("Fictional", a.root).id;
    c.store.updateProject(c.projectId, { status: "tracked" });
    expect(c.projectId).not.toBe(a.projectId);
    take(c, fileOf(a), "undecided");
    expect(closing(c)).toEqual(["user", "user"]);
  });

  it("gets the same event under the project ID of this computer", () => {
    const c = blank("C");
    c.projectId = c.store.addProject("Fictional", a.root).id;
    c.store.updateProject(c.projectId, { status: "tracked" });
    take(c, fileOf(a), "undecided");
    c.store.updateOutstandingItemStatus(item, "completed", "web");
    c.store.updateOutstandingItemStatus(item, "pending", "web");
    changedApart();
    expect(take(c, fileOf(a), "file").asked).toEqual(["outstanding_items"]);
    expect(closing(c)).toEqual(["user", "user"]);
    expect(events(c).at(-1)).toMatchObject({ source: "web", project_id: c.projectId });
  });

  it("says as before who closed it where nothing was chosen", () => {
    changedApart();
    const mine = events(a);
    expect(take(a, fileOf(b), "undecided").asked).toEqual(["outstanding_items"]);
    expect(closing(a)).toEqual(["source_session", "source_session"]);
    expect(events(a).filter(({ to_status }) => to_status === "not_needed")).toEqual(
      mine.filter(({ to_status }) => to_status === "not_needed"),
    );
  });

  it("is open where the open copy is chosen, and nobody closed it", () => {
    changedApart();
    take(a, fileOf(b), "file");
    expect(row(a, "outstanding_items", `id = '${item}'`).status).toBe("pending");
    expect(closing(a)).toEqual([]);
    expect(events(a).filter(({ from_status }) => from_status === "not_needed")).toEqual([]);
  });

  it("says as before who closed it where the other copy is closed too, and only its status was chosen", () => {
    changedApart();
    b.store.updateOutstandingItemStatus(item, "completed", "web");
    const written = [...events(a), ...events(b)].map(({ id }) => id);
    expect(take(b, fileOf(a), "file").asked).toEqual(["outstanding_items"]);
    expect(closing(b)).toEqual(["source_session", "source_session"]);
    expect(written).toEqual(expect.arrayContaining(events(b).map(({ id }) => id)));
  });

  it("gets no second event from the same file", () => {
    changedApart();
    const file = fileOf(b);
    take(a, file, "local");
    const once = events(a);
    for (const side of ["local", "file"] as const) {
      const { asked, result } = take(a, file, side);
      expect([asked, result.changed]).toEqual([[], false]);
      expect(events(a)).toEqual(once);
    }
  });

  it("gets one event where both computers keep it closed, whichever takes the other's file first", () => {
    changedApart();
    const [ofA, ofB] = [fileOf(a), fileOf(b)];
    take(a, ofB, "local");
    take(b, ofA, "file");
    expect(events(a)).toEqual(events(b));
    for (const [to, from] of [
      [a, b],
      [b, a],
    ] as const) {
      expect(take(to, fileOf(from), "undecided").asked).toEqual([]);
    }
    expect(events(a)).toEqual(events(b));
    expect([closing(a), closing(b)]).toEqual([
      ["user", "user"],
      ["user", "user"],
    ]);
  });

  /** A computer with the copy of A from before the choice, which counts nothing the others do: it is asked again. */
  function putBack() {
    const again = twin(a, "A again");
    const { author } = again.db.prepare("SELECT author FROM change_revisions").get()!;
    again.db
      .prepare("UPDATE outstanding_items SET vv = ? WHERE id = ?")
      .run(JSON.stringify({ [String(author)]: 1 }), item);
    return again;
  }

  it("gets the event once where the same choice is made again, and the event came with a file", () => {
    changedApart();
    const open = fileOf(b);
    let again = putBack();
    take(a, open, "local");
    const [chosen, ...others] = events(a).filter(({ source, to_status }) => source === "web" && to_status === CLOSED);
    expect(others).toEqual([]);
    a.store.updateOutstandingItemStatus(item, "pending", "web");
    const file = fileOf(a);
    const ofChoice = (pc: Pc) => events(pc).filter(({ id }) => id === chosen!.id);
    // Not answered: the event comes with the file, and the row here is still the one its list closed.
    expect(take(again, file, "undecided").asked).toEqual(["outstanding_items"]);
    expect([ofChoice(again), closing(again)]).toEqual([[chosen], ["source_session", "source_session"]]);
    // Answered with a file that has the event, and on another computer with one that does not.
    again.store.close();
    const other = reopened(again, "another");
    again = reopened(again, "A again");
    const { asked, result } = take(again, file, "local");
    expect([asked, result.additions.outstanding_item_events ?? 0]).toEqual([["outstanding_items"], 0]);
    expect(take(other, open, "local").asked).toEqual(["outstanding_items"]);
    for (const pc of [again, other]) {
      expect(ofChoice(pc)).toEqual([chosen]);
      expect(closing(pc)).toEqual(["user", "user"]);
    }
  });

  it("gets the event once where the choice is made with the first file that has it", () => {
    changedApart();
    const again = putBack();
    take(a, fileOf(b), "local");
    a.store.updateOutstandingItemStatus(item, "pending", "web");
    const kept = events(a);
    const { asked, result } = take(again, fileOf(a), "local");
    expect(asked).toEqual(["outstanding_items"]);
    expect(events(again)).toEqual(kept);
    expect(result.additions.outstanding_item_events).toBe(kept.length - 2);
    expect(closing(again)).toEqual(["user", "user"]);
  });

  it("says as before who closed it where the file is newer, and nothing is asked", () => {
    const left = { sessionId: session, idempotencyKey: "leave", mode: "patch" as const };
    a.store.updateSessionWorkSummary({ ...left, workSummary: { nextSteps: [] } }, "agent");
    expect(take(b, fileOf(a), "file").asked).toEqual([]);
    expect(closing(b)).toEqual(["source_session", "source_session"]);
    expect(events(b)).toEqual(events(a));
  });
});

it("leaves the closer of an item somebody had closed", () => {
  const lists = { outcomes: ["Done."], scope: [], decisions: [], verification: [], nextSteps: ["Oil it."] };
  const closer = finalize(b, { idempotencyKey: "closer", title: "Closer", diagrams: [], workSummary: lists });
  const closed = b.store.resolveOutstandingItems({ sessionId: closer, supersededOutstandingItemIds: [item] });
  expect(closed.outcome).toBe("outstanding_items_resolved");
  a.store.updateOutstandingItemStatus(item, "completed", "web");
  a.store.updateOutstandingItemStatus(item, "pending", "web");
  const count = events(b).length;
  take(b, fileOf(a), "local");
  expect(closing(b)).toEqual(["later_session", "later_session"]);
  expect(events(b)).toHaveLength(count + 2);
});
