import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openWorld } from "./write-receipt-bounds/harness.js";

type Receipt = {
  session: { id: string };
  resolved?: number;
  superseded?: number;
  unresolved?: unknown;
};

const hour = (at: number) => new Date(Date.UTC(2026, 0, 1, at)).toISOString();
const LISTS = ["resolvedOutstandingItemIds", "supersededOutstandingItemIds"] as const;
const CLOSED = { resolvedOutstandingItemIds: "completed", supersededOutstandingItemIds: "not_needed" } as const;

let world: Awaited<ReturnType<typeof openWorld>>;

beforeEach(async () => {
  world = await openWorld("Synthetic");
});

afterEach(() => world.close());

const work = (nextSteps: string[]) => ({ outcomes: [], scope: [], decisions: [], verification: [], nextSteps });

const items = () =>
  world.store.databaseHandle.prepare("SELECT id, text, status FROM outstanding_items").all() as Array<{
    id: string;
    text: string;
    status: string;
  }>;
const statusOf = (id: string) => items().find((item) => item.id === id)!.status;

/** The pending item a Session of the given hour leaves. */
function leave(step: string, at: number): string {
  world.seedSession(step, { completedAt: hour(at), workSummary: work([step]) });
  return items().find(({ text }) => text === step)!.id;
}

/** A finalize that gives its completion time, as one written afterwards does. */
async function finalize(at: number, change: object, key = "late"): Promise<Receipt> {
  const { json } = await world.call("work_finalize_session", {
    projectRoot: world.root,
    idempotencyKey: key,
    title: "Fictional work",
    summary: "Fictional work is done.",
    changedFiles: [],
    verification: { status: "not_run" },
    workSummary: work(["Fictional next"]),
    completedAt: hour(at),
    ...change,
  });
  return json as unknown as Receipt;
}

describe.each(LISTS)("%s of a finalize completed in the past", (list) => {
  it("closes the earlier item, one of its own time that was there before it, and leaves the later one, on the first call and on a repeat", async () => {
    const closed = [leave("Fictional earlier step", 1), leave("Fictional step of the same time", 3)];
    const left = [leave("Fictional later step", 5)];
    const refused = { items: left.map((id) => expect.objectContaining({ list, id, code: "not_earlier" })) };

    const first = await finalize(3, { [list]: [...closed, ...left] });
    expect([...closed, ...left].map(statusOf)).toEqual([CLOSED[list], CLOSED[list], "pending"]);
    expect(first.unresolved).toMatchObject(refused);

    const again = await finalize(3, { [list]: [...closed, ...left] });
    expect(again.unresolved).toMatchObject(refused);
    expect(left.map(statusOf)).toEqual(["pending"]);
  });

  it("answers with the code of work_resolve_outstanding_items", async () => {
    const later = leave("Fictional later step", 5);
    const { session } = await finalize(3, {});
    const { json } = await world.call("work_resolve_outstanding_items", { sessionId: session.id, [list]: [later] });
    expect(json).toMatchObject({ unchanged: { [list]: { not_earlier: [0] } } });
  });
});

it("closes the items of the start record it completes, whatever time it gives", async () => {
  const start = { verification: { status: "in_progress" }, completedAt: undefined };
  await finalize(0, { ...start, workSummary: work(["Fictional first", "Fictional second"]) });
  const [first, second] = ["Fictional first", "Fictional second"].map(
    (step) => items().find(({ text }) => text === step)!.id,
  );
  const done = await finalize(3, { resolvedOutstandingItemIds: [first], supersededOutstandingItemIds: [second] });
  expect(done).not.toHaveProperty("unresolved");
  expect([statusOf(first!), statusOf(second!)]).toEqual(["completed", "not_needed"]);
});
